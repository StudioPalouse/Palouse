import { PASSWORD_MIN, UNNAMED_ORGANIZATION } from "@palouse/schemas";
import { Alert, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ApiError, api, currentOrg, queries, queryClient } from "../api.ts";
import { ROLE_LABEL } from "../format.ts";
import { Door } from "../layout.tsx";
import { agentIsWaiting } from "./agents.tsx";
import { CodeForm } from "./two-step.tsx";

export const values = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
};
export const SIGN_UP_KEY = "palouse.sign-up";
const INVITE_KEY = "palouse.invitation";
/** Read once, then taken out of the address bar and history. */
export const takeToken = () => {
  const token = location.hash.slice(1);
  if (token) history.replaceState(history.state, "", location.pathname);
  return token;
};

export function SignIn() {
  const navigate = useNavigate();
  const signUp = useQuery(queries.signUp);
  const signIn = useMutation({
    mutationFn: (v: Record<string, string>) => api.signIn(v.email ?? "", v.password ?? ""),
    onSuccess: ({ twoStep }) => (twoStep ? undefined : finish()),
  });
  const finish = async () => {
    // Read again from the start, because the address has to stay exactly as the agent sent it.
    if (agentIsWaiting && location.search) return location.assign(agentIsWaiting);
    queryClient.clear();
    const waiting = (key: string) => sessionStorage.getItem(key);
    await navigate({ to: waiting(INVITE_KEY) ? "/invite" : waiting(SIGN_UP_KEY) ? "/sign-up" : "/" });
  };
  if (signIn.data?.twoStep) {
    return (
      <Door title="Enter your code">
        <CodeForm onDone={finish} action="Sign in" />
        <button type="button" className="btn" onClick={() => signIn.reset()}>
          Start over
        </button>
      </Door>
    );
  }
  const status = signIn.error instanceof ApiError ? signIn.error.status : 0;
  return (
    <Door title="Sign in">
      {agentIsWaiting && <p>An agent wants to connect to Palouse. Sign in first, then you decide.</p>}
      <form className="flex flex-col gap-4" onSubmit={(e) => signIn.mutate(values(e))}>
        <TextField label="Email" name="email" type="email" autoComplete="username" required />
        <TextField label="Password" name="password" type="password" autoComplete="current-password" required />
        {signIn.error && (
          <Alert>
            {status === 401
              ? "That email and password don't match an account."
              : status === 429
                ? "Too many tries. Wait 15 minutes, then try again, or reset your password."
                : signIn.error.message}
          </Alert>
        )}
        <button type="submit" className="btn btn-primary" disabled={signIn.isPending}>
          Sign in
        </button>
      </form>
      <Link to="/forgot-password">Forgot your password?</Link>
      {signUp.data?.open ? (
        <p>
          New to Palouse? <Link to="/sign-up">Sign up with your work email</Link>
        </p>
      ) : (
        signUp.data && (
          <p className="small muted">Palouse is by invitation only. Ask your admin if you need an account.</p>
        )
      )}
    </Door>
  );
}

export function ForgotPassword() {
  const request = useMutation({ mutationFn: (v: Record<string, string>) => api.requestReset(v.email ?? "") });
  return (
    <Door title="Reset your password">
      {request.isSuccess ? (
        <p role="status">If there's an account for that address, we sent it a link. It works for one hour.</p>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => request.mutate(values(e))}>
          <TextField label="Email" name="email" type="email" autoComplete="username" required />
          {request.error && <Alert>{request.error.message}</Alert>}
          <button type="submit" className="btn btn-primary" disabled={request.isPending}>
            Email me a link
          </button>
        </form>
      )}
      <Link to="/sign-in">Back to sign in</Link>
    </Door>
  );
}

export const newPassword = {
  name: "password",
  type: "password",
  autoComplete: "new-password",
  minLength: PASSWORD_MIN,
  required: true,
  hint: `At least ${PASSWORD_MIN} characters`,
} as const;

/** Typed twice, because a slip in a new account's password would lock its owner out. */
export function ChoosePassword() {
  const [first, setFirst] = useState("");
  const [again, setAgain] = useState("");
  const [left, setLeft] = useState(false);
  const differs = again !== first;
  return (
    <>
      <TextField label="Password" {...newPassword} value={first} onChange={(e) => setFirst(e.target.value)} />
      {/* No name, so it isn't sent. */}
      <TextField
        label="Confirm password"
        type="password"
        autoComplete="new-password"
        required
        value={again}
        onChange={(e) => setAgain(e.target.value)}
        onBlur={() => setLeft(true)}
        ref={(input) => input?.setCustomValidity(differs ? "The passwords don't match" : "")}
        error={left && again && differs ? "The passwords don't match" : undefined}
      />
    </>
  );
}

export function ResetPassword() {
  const [token] = useState(takeToken);
  const reset = useMutation({
    mutationFn: (v: Record<string, string>) => api.resetPassword(token, v.password ?? ""),
  });
  return (
    <Door title="Choose a new password">
      {reset.isSuccess ? (
        <p role="status">Your password is changed, and you're signed out everywhere else.</p>
      ) : token ? (
        <form className="flex flex-col gap-4" onSubmit={(e) => reset.mutate(values(e))}>
          <TextField label="New password" {...newPassword} />
          {reset.error && <Alert>{reset.error.message}</Alert>}
          <button type="submit" className="btn btn-primary" disabled={reset.isPending}>
            Save password
          </button>
        </form>
      ) : (
        <p>Open the link from your email to choose a new password.</p>
      )}
      <Link to={reset.isSuccess || token ? "/sign-in" : "/forgot-password"}>
        {reset.isSuccess || token ? "Go to sign in" : "Send a new link"}
      </Link>
    </Door>
  );
}

export /** "ridgeline-freight.com" is probably "Ridgeline Freight". They can change it. */
const guessName = (email: string) =>
  (email.split("@")[1] ?? "")
    .split(".")[0]
    ?.split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

export const OrganizationName = ({ suggested }: { suggested: string | undefined }) => (
  <TextField
    label="Organization name"
    name="organizationName"
    defaultValue={suggested}
    autoComplete="organization"
    maxLength={120}
    required
  />
);

export function AcceptInvitation() {
  const navigate = useNavigate();
  // Kept for this tab, so it survives going to sign in and back.
  const [token] = useState(() => {
    const fresh = takeToken();
    if (fresh) sessionStorage.setItem(INVITE_KEY, fresh);
    return fresh || (sessionStorage.getItem(INVITE_KEY) ?? "");
  });
  const preview = useQuery({
    queryKey: ["invitation", token],
    queryFn: () => api.previewInvitation(token),
    enabled: !!token,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const me = useQuery({ ...queries.me, retry: false });
  const accept = useMutation({
    mutationFn: async (v: Record<string, string>) => {
      const joined = await api.acceptInvitation({ token, ...v });
      sessionStorage.removeItem(INVITE_KEY);
      if (v.password) await api.signIn(preview.data?.email ?? "", v.password);
      return joined;
    },
    onSuccess: async ({ organizationId }) => {
      currentOrg.set(organizationId);
      queryClient.clear();
      await navigate({ to: "/" });
    },
  });

  if (!token || preview.error) {
    if (preview.error) sessionStorage.removeItem(INVITE_KEY);
    return (
      <Door title="Invitation">
        <p>{preview.error?.message ?? "Open the link from your invitation email."}</p>
        <Link to="/sign-in">Go to sign in</Link>
      </Door>
    );
  }
  if (!preview.data || me.isPending) return <Door title="Invitation">Loading</Door>;
  const { email, role, organizationName, hasAccount, firstAdmin } = preview.data;
  const signedInAs = me.data?.user.email;
  return (
    <Door title={firstAdmin ? "Set up your organization" : `Join ${organizationName}`}>
      {firstAdmin ? (
        <p>You're the first one here, so you'll be its admin. You sign in as {email}.</p>
      ) : (
        <p>
          You're invited as {email}. Your role is {ROLE_LABEL[role].toLowerCase()}.
        </p>
      )}
      {signedInAs === email ? (
        <button type="button" className="btn btn-primary" disabled={accept.isPending} onClick={() => accept.mutate({})}>
          Join {organizationName}
        </button>
      ) : signedInAs ? (
        <>
          <p>You're signed in as {signedInAs}. Sign out, then open the invitation again.</p>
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
        </>
      ) : hasAccount ? (
        <Link to="/sign-in" className="btn btn-primary">
          Sign in to accept
        </Link>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={(e) => accept.mutate(values(e))}>
          {firstAdmin && (
            <OrganizationName
              suggested={organizationName === UNNAMED_ORGANIZATION ? guessName(email) : organizationName}
            />
          )}
          <TextField label="Your name" name="name" autoComplete="name" maxLength={120} required />
          <ChoosePassword />
          <button type="submit" className="btn btn-primary" disabled={accept.isPending}>
            {firstAdmin ? "Create organization" : "Create account"}
          </button>
        </form>
      )}
      {accept.error && <Alert>{accept.error.message}</Alert>}
    </Door>
  );
}
