import { type Me, mustSetUpTwoStep, needsTwoStep, TWO_STEP_SKIP_DAYS } from "@palouse/schemas";
import { Alert, Icon, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { encode } from "uqr";
import { ApiError, api, currentOrg, onCodeNeeded, queries, queryClient } from "../api.ts";
import { formatDay, formatMoment } from "../format.ts";
import { Door, useMe } from "../layout.tsx";

/** One field for a code from the app, with a way to use a backup code. */
export function CodeForm({ onDone, action }: { onDone: () => unknown; action: string }) {
  const [backup, setBackup] = useState(false);
  const send = useMutation({
    mutationFn: (code: string) => (backup ? api.sendBackupCode(code) : api.sendCode(code)),
    onSuccess: onDone,
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get("code")));
      }}
    >
      {backup ? (
        <TextField key="backup" label="Backup code" name="code" autoComplete="off" spellCheck={false} required />
      ) : (
        <TextField
          key="code"
          label="6-digit code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\s*\d{3}\s?\d{3}\s*"
          title="The 6 digits in your authenticator app"
          hint="From your authenticator app"
          required
        />
      )}
      {send.error && <Alert>{send.error.message}</Alert>}
      <button type="submit" className="btn btn-primary" disabled={send.isPending}>
        {action}
      </button>
      <button
        type="button"
        className="btn"
        onClick={() => {
          send.reset();
          setBackup(!backup);
        }}
      >
        {backup ? "Use my authenticator app" : "Use a backup code"}
      </button>
    </form>
  );
}

/** Puts the focus back once the button can have it, unless the person has moved on by then. */
function giveBack(to: HTMLElement) {
  const lost = () => !document.activeElement || document.activeElement === document.body;
  const ready = () => {
    if (to.matches(":disabled")) return false;
    if (to.isConnected && lost()) to.focus();
    return true;
  };
  if (ready()) return;
  const watch = new MutationObserver(() => ready() && watch.disconnect());
  watch.observe(to, { attributeFilter: ["disabled"] });
  setTimeout(() => watch.disconnect(), 30_000);
}

/** Appears when a change needs a fresh code, then lets the change go ahead. */
export function ConfirmCode() {
  const dialog = useRef<HTMLDialogElement>(null);
  const answer = useRef<((done: boolean) => void) | null>(null);
  const [asking, setAsking] = useState(false);
  // Opens once the form is in it, so the focus goes to the field.
  useEffect(() => {
    if (asking) dialog.current?.showModal();
  }, [asking]);
  /** What the person used last. The browser forgets it, because the button is turned off while the change is sent. */
  const from = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = ({ target }: FocusEvent) => {
      if (target instanceof HTMLElement && !dialog.current?.contains(target)) from.current = target;
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);
  useEffect(() => {
    onCodeNeeded(
      () =>
        new Promise((resolve) => {
          answer.current?.(false);
          answer.current = resolve;
          setAsking(true);
        }),
    );
    return () => onCodeNeeded(undefined);
  }, []);
  const finish = (done: boolean) => {
    answer.current?.(done);
    answer.current = null;
    setAsking(false);
    dialog.current?.close();
    if (from.current) giveBack(from.current);
  };
  return (
    <dialog ref={dialog} className="dialog" aria-labelledby="confirm-code" onClose={() => finish(false)}>
      {asking && (
        <div className="flex flex-col gap-4 p-6">
          <h2 id="confirm-code">Confirm it's you</h2>
          <p>This affects who can get in, so we need a fresh code.</p>
          <CodeForm onDone={() => finish(true)} action="Confirm" />
          <button type="button" className="btn" onClick={() => finish(false)}>
            Cancel
          </button>
        </div>
      )}
    </dialog>
  );
}

function PasswordForm({
  action,
  hint,
  run,
  children,
}: {
  action: string;
  hint: string;
  run: (password: string) => Promise<unknown>;
  children?: ReactNode;
}) {
  const send = useMutation({ mutationFn: run });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get("password")));
      }}
    >
      <TextField
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        hint={hint}
        required
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={send.isPending}>
          {action}
        </button>
        {children}
      </div>
    </form>
  );
}

function QrCode({ value }: { value: string }) {
  const { data, size } = encode(value, { border: 3 });
  const path = data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  // Always dark on light, because many phone cameras can't read the reverse.
  return (
    <svg
      role="img"
      aria-label="QR code for your authenticator app"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="qr"
    >
      <path d={path} />
    </svg>
  );
}

/** Made in the browser, so the codes aren't sent anywhere again. */
function download(codes: string[]) {
  const text = [
    "Palouse backup codes",
    `For ${location.host}, made ${formatMoment(new Date().toISOString())}`,
    "Each code signs you in once if you lose your phone. Keep this file private.",
    "",
    ...codes,
    "",
  ].join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "palouse-backup-codes.txt" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function BackupCodes({ codes }: { codes: string[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p>
        Each of these signs you in once if you lose your phone. Keep them somewhere safe, like a password manager. We
        won't show them again.
      </p>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1 font-(family-name:--font-mono)" aria-label="Backup codes">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2 *:flex-1">
        <button type="button" className="btn" onClick={() => download(codes)}>
          Download codes
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => navigator.clipboard.writeText(codes.join("\n")).then(() => setCopied(true))}
        >
          {copied ? "Copied" : "Copy codes"}
        </button>
      </div>
    </>
  );
}

export function SetUpTwoStep() {
  const navigate = useNavigate();
  const me = useQuery({ ...queries.me, retry: false });
  const [setup, setSetup] = useState<{ uri: string; backupCodes: string[] }>();
  const [on, setOn] = useState(false);
  const start = useMutation({ mutationFn: api.startTwoStep, onSuccess: setSetup });
  if (me.error instanceof ApiError && me.error.status === 401) {
    return (
      <Door title="Two-step sign-in">
        <Link to="/sign-in">Sign in first</Link>
      </Door>
    );
  }
  if (on && setup) {
    return (
      <Door title="Save your backup codes">
        <BackupCodes codes={setup.backupCodes} />
        <button
          type="button"
          className="btn btn-primary"
          onClick={async () => {
            queryClient.clear();
            await navigate({ to: "/" });
          }}
        >
          I saved them
        </button>
      </Door>
    );
  }
  if (setup) {
    const key = new URL(setup.uri).searchParams.get("secret") ?? "";
    return (
      <Door title="Add Palouse to your app">
        <p>
          Scan this with your authenticator app, then enter the code it shows. On your phone, use the button instead.
        </p>
        <QrCode value={setup.uri} />
        <a href={setup.uri} className="btn">
          Open your authenticator app
        </a>
        <p>If neither works, type this key into the app:</p>
        <p className="font-(family-name:--font-mono) [overflow-wrap:anywhere]">{key.match(/.{1,4}/g)?.join(" ")}</p>
        <SetupCode onDone={() => setOn(true)} />
      </Door>
    );
  }
  if (me.data?.user.twoStep) {
    return (
      <Door title="Two-step sign-in is on">
        <Link to="/">Open Palouse</Link>
      </Door>
    );
  }
  return (
    <Door title="Set up two-step sign-in">
      <p>You'll enter a code from your phone when you sign in, so a stolen password isn't enough to get in.</p>
      <p>Any authenticator app works, such as 1Password, Google Authenticator or Microsoft Authenticator.</p>
      {start.error && <Alert>{start.error.message}</Alert>}
      <button type="button" className="btn btn-primary" disabled={start.isPending} onClick={() => start.mutate()}>
        Continue
      </button>
      {me.data && <NotNow me={me.data} />}
    </Door>
  );
}

/** A way past for now: once, for a few days. */
function NotNow({ me }: { me: Me }) {
  const navigate = useNavigate();
  const skip = useMutation({
    mutationFn: api.skipTwoStep,
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/" });
    },
  });
  const org = currentOrg.pick(me.organizations);
  if (!org) return null;
  if (!mustSetUpTwoStep(org, me.user)) {
    return (
      <>
        {needsTwoStep(org) && me.user.twoStepSkipUntil && (
          <p className="small muted">
            You put this off until {formatDay(me.user.twoStepSkipUntil)}. You need it before you can change who has
            access.
          </p>
        )}
        <Link to="/" className="btn">
          Back to Palouse
        </Link>
      </>
    );
  }
  if (me.user.twoStepSkipUntil) return <p className="small muted">You can only put this off once.</p>;
  return (
    <>
      <button type="button" className="btn" disabled={skip.isPending} onClick={() => skip.mutate()}>
        Skip for {TWO_STEP_SKIP_DAYS} days
      </button>
      <p className="small muted">You can do this once. Until you set it up, you can't invite people or change roles.</p>
      {skip.error && <Alert>{skip.error.message}</Alert>}
    </>
  );
}

/** On every page while someone is putting it off. */
export function TwoStepReminder() {
  const { user, org } = useMe();
  if (user.twoStep || !needsTwoStep(org) || !user.twoStepSkipUntil) return null;
  return (
    <aside className="card flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" aria-label="Two-step sign-in">
      <span className="text-(--medium)">
        <Icon name="warn" />
      </span>
      <p className="flex-[1_1_220px]">
        Set up two-step sign-in by {formatDay(user.twoStepSkipUntil)}. After that you'll need it to open Palouse.
      </p>
      <Link to="/two-step" className="btn">
        Set it up
      </Link>
    </aside>
  );
}

/** On every page while the organization lets members in with only a password. */
export function TwoStepWarning() {
  const { user, org } = useMe();
  if (org.requireTwoStep) return null;
  return (
    <aside className="card flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" aria-label="Sign-in warning">
      <span className="text-(--medium)">
        <Icon name="warn" />
      </span>
      <p className="flex-[1_1_220px]">
        {org.name} doesn't require two-step sign-in for everyone, so a stolen password could be enough to get in.
        {org.role !== "admin" && user.twoStep && " Ask an admin to require it."}
      </p>
      {org.role === "admin" ? (
        <Link to="/organization" hash="two-step" className="btn">
          Require it
        </Link>
      ) : (
        !user.twoStep && (
          <Link to="/two-step" className="btn">
            Set up yours
          </Link>
        )
      )}
    </aside>
  );
}

function SetupCode({ onDone }: { onDone: () => void }) {
  const send = useMutation({ mutationFn: api.sendCode, onSuccess: onDone });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get("code")));
      }}
    >
      <TextField label="6-digit code" name="code" inputMode="numeric" autoComplete="one-time-code" required />
      {send.error && <Alert>{send.error.message}</Alert>}
      <button type="submit" className="btn btn-primary" disabled={send.isPending}>
        Turn on
      </button>
    </form>
  );
}

/** On the account page. */
export function TwoStep({ user, required }: { user: Me["user"]; required: boolean }) {
  const navigate = useNavigate();
  const [doing, setDoing] = useState<"codes" | "off" | null>(null);
  const [codes, setCodes] = useState<string[]>();
  const cancel = (
    <button type="button" className="btn" onClick={() => setDoing(null)}>
      Cancel
    </button>
  );
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5">
      <h2>Two-step sign-in</h2>
      {!user.twoStep ? (
        <>
          <p>Ask for a code from your phone when you sign in, so a stolen password isn't enough to get in.</p>
          <Link to="/two-step" className="btn self-start">
            Set it up
          </Link>
        </>
      ) : codes ? (
        <BackupCodes codes={codes} />
      ) : doing === "codes" ? (
        <PasswordForm
          action="Make new codes"
          hint="Your old backup codes stop working"
          run={async (password) => {
            setCodes((await api.newBackupCodes(password)).backupCodes);
            setDoing(null);
          }}
        >
          {cancel}
        </PasswordForm>
      ) : doing === "off" ? (
        <PasswordForm
          action={required ? "Change phone" : "Turn off"}
          hint={
            required
              ? "This removes your current phone. You'll set up the new one next."
              : "A password will be enough to sign in"
          }
          run={async (password) => {
            await api.stopTwoStep(password);
            await queryClient.invalidateQueries({ queryKey: ["me"] });
            setDoing(null);
            if (required) await navigate({ to: "/two-step" });
          }}
        >
          {cancel}
        </PasswordForm>
      ) : (
        <>
          <p>It's on. You enter a code from your authenticator app when you sign in.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => setDoing("codes")}>
              New backup codes
            </button>
            <button type="button" className="btn" onClick={() => setDoing("off")}>
              {required ? "Use a different phone" : "Turn off"}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
