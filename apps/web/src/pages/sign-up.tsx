import { PASSWORD_MIN } from "@palouse/schemas";
import { Alert, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { api, currentOrg, queries, queryClient } from "../api.ts";
import { Door } from "../layout.tsx";
import { newPassword, SIGN_UP_KEY, takeToken, values } from "./door.tsx";

/** From the link, or an earlier one. Kept for this tab, so it survives going to sign in and back. */
function keptToken() {
  const fresh = takeToken();
  if (fresh) sessionStorage.setItem(SIGN_UP_KEY, fresh);
  return fresh || (sessionStorage.getItem(SIGN_UP_KEY) ?? "");
}

/** Asks for an email, or goes on from the link in one. */
export function SignUp() {
  const [token, setToken] = useState(keptToken);
  useEffect(() => {
    // The link was opened in the tab that asked for it, which doesn't load the page again.
    const follow = () => setToken(keptToken());
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);
  const startOver = () => {
    sessionStorage.removeItem(SIGN_UP_KEY);
    setToken("");
  };
  return token ? <FromEmail token={token} startOver={startOver} /> : <AskEmail />;
}

function AskEmail() {
  const open = useQuery(queries.signUp);
  const send = useMutation({ mutationFn: (v: Record<string, string>) => api.signUp((v.email ?? "").trim()) });
  if (open.data && !open.data.open) {
    return (
      <Door title="Sign up">
        <p>This Palouse is by invitation only. Ask your admin to invite you.</p>
        <Link to="/sign-in">Go to sign in</Link>
      </Door>
    );
  }
  if (send.isSuccess) {
    return (
      <Door title="Check your email">
        <p role="status">
          We sent a link to {send.variables.email}. Open it to go on. If it doesn't arrive in a few minutes, look in
          your spam folder.
        </p>
        <button type="button" className="btn" onClick={() => send.reset()}>
          Use a different email
        </button>
      </Door>
    );
  }
  return (
    <Door title="Sign up">
      <p>The first person from a company sets up its organization. After that, people ask to join.</p>
      <form className="flex flex-col gap-4" onSubmit={(e: FormEvent<HTMLFormElement>) => send.mutate(values(e))}>
        <TextField
          label="Work email"
          name="email"
          type="email"
          autoComplete="username"
          hint="Not a personal one, like Gmail or Outlook"
          required
        />
        {send.error && <Alert>{send.error.message}</Alert>}
        <button type="submit" className="btn btn-primary" disabled={send.isPending}>
          Email me a link
        </button>
      </form>
      <Link to="/sign-in">I already have an account</Link>
    </Door>
  );
}

/** "ridgeline-freight.com" is probably "Ridgeline Freight". They can change it. */
const guessName = (email: string) =>
  (email.split("@")[1] ?? "")
    .split(".")[0]
    ?.split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

function FromEmail({ token, startOver }: { token: string; startOver: () => void }) {
  const navigate = useNavigate();
  const preview = useQuery({
    queryKey: ["sign-up", token],
    queryFn: () => api.previewSignUp(token),
    retry: false,
    // Someone else from the company may have been faster.
    staleTime: 0,
  });
  const me = useQuery({ ...queries.me, retry: false });
  const create = useMutation({
    mutationFn: async (v: Record<string, string>) => {
      const made = await api.completeSignUp({ token, organizationName: v.organizationName ?? "", ...account(v) });
      sessionStorage.removeItem(SIGN_UP_KEY);
      if (v.password) await api.signIn(preview.data?.email ?? "", v.password);
      return made;
    },
    onSuccess: async ({ organizationId }) => {
      currentOrg.set(organizationId);
      queryClient.clear();
      await navigate({ to: "/" });
    },
    onError: () => preview.refetch(),
  });
  const ask = useMutation({
    mutationFn: () => api.askToJoin(token),
    onSuccess: () => sessionStorage.removeItem(SIGN_UP_KEY),
  });

  if (preview.error) {
    return (
      <Door title="Sign up">
        <p>{preview.error.message}</p>
        <button type="button" className="btn btn-primary" onClick={startOver}>
          Start again
        </button>
      </Door>
    );
  }
  if (!preview.data || me.isPending) return <Door title="Sign up">Loading</Door>;
  const { email, hasAccount, organizationName } = preview.data;
  const signedInAs = me.data?.user.email;

  if (organizationName) {
    return (
      <Door title={`${organizationName} is on Palouse`}>
        {ask.isSuccess ? (
          <p role="status">
            We told the admins at {organizationName}. When one of them lets you in, you'll get an email with a link.
          </p>
        ) : (
          <>
            <p>Someone from your company already set it up. Ask to join, and an admin decides.</p>
            {ask.error && <Alert>{ask.error.message}</Alert>}
            <button type="button" className="btn btn-primary" disabled={ask.isPending} onClick={() => ask.mutate()}>
              Ask to join
            </button>
          </>
        )}
        <Link to="/sign-in">Go to sign in</Link>
      </Door>
    );
  }
  if (signedInAs && signedInAs !== email) {
    return (
      <Door title="Set up your organization">
        <p>
          You're signed in as {signedInAs}. Sign out to go on as {email}.
        </p>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            await api.signOut();
            queryClient.removeQueries({ queryKey: ["me"] });
            await me.refetch();
          }}
        >
          Sign out
        </button>
      </Door>
    );
  }
  if (hasAccount && !signedInAs) {
    return (
      <Door title="Set up your organization">
        <p>You already have an account as {email}. Sign in, and you'll come back here.</p>
        <Link to="/sign-in" className="btn btn-primary">
          Sign in to go on
        </Link>
      </Door>
    );
  }
  return (
    <Door title="Set up your organization">
      <p>You're the first from your company, so you'll be its admin. You sign in as {email}.</p>
      <form className="flex flex-col gap-4" onSubmit={(e: FormEvent<HTMLFormElement>) => create.mutate(values(e))}>
        <TextField
          label="Organization name"
          name="organizationName"
          defaultValue={guessName(email)}
          autoComplete="organization"
          maxLength={120}
          required
        />
        {!signedInAs && (
          <>
            <TextField label="Your name" name="name" autoComplete="name" maxLength={120} required />
            <TextField label="Password" {...newPassword} hint={`At least ${PASSWORD_MIN} characters`} />
          </>
        )}
        {create.error && <Alert>{create.error.message}</Alert>}
        <button type="submit" className="btn btn-primary" disabled={create.isPending}>
          Create organization
        </button>
      </form>
    </Door>
  );
}
const account = (v: Record<string, string>) => (v.password ? { name: v.name ?? "", password: v.password } : {});
