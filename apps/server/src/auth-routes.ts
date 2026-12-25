import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { type Auth, CLIENT_IP_HEADER } from "./auth.ts";
import { type atMost, networkOf, type worthRecording } from "./limits.ts";
import { logError } from "./log.ts";
import { type MailConfig, sendMail, twoStepOffEmail, twoStepOnEmail } from "./mail.ts";

/**
 * The only sign-in addresses anyone can reach. Better Auth has many more, such as changing your
 * name or email, which would skip our checks and the audit log.
 */
const ROUTES = {
  "/sign-in/email": "sign_in",
  "/sign-out": "sign_out",
  "/request-password-reset": "password_reset_requested",
  "/reset-password": "password_reset",
  "/change-password": "password_changed",
  "/two-factor/verify-totp": "two_step_code",
  "/two-factor/verify-backup-code": "backup_code",
  "/two-factor/disable": "two_step_off",
  "/two-factor/generate-backup-codes": "backup_codes_replaced",
} as const;
type Type = (typeof ROUTES)[keyof typeof ROUTES];

/** Checked against the password of whoever is signed in. */
const PASSWORD_AGAIN: Type[] = ["password_changed", "two_step_off", "backup_codes_replaced"];
const CODES: Type[] = ["two_step_code", "backup_code"];
/** Someone who finds an open session shouldn't be able to remove the second step, even with the password. */
const RECENT: Type[] = ["two_step_off", "backup_codes_replaced"];

const MESSAGES: Record<string, string> = {
  INVALID_CODE: "That code isn't right. Check your authenticator app and try again.",
  INVALID_BACKUP_CODE: "That backup code isn't right, or it was already used.",
  INVALID_TWO_FACTOR_COOKIE: "That took too long. Sign in again.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Too many wrong codes. Sign in again.",
  ACCOUNT_TEMPORARILY_LOCKED: "Too many wrong codes. Wait 15 minutes, then try again.",
  INVALID_PASSWORD: "That password isn't right.",
};
export const CONFIRM = { error: "Enter a code from your authenticator app to do this", code: "confirm" };

const json = (status: number, body: object, headers = new Headers()) => {
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status, headers });
};
const text = (value: unknown) => (typeof value === "string" ? value : "");

type Answer = {
  user?: { id?: string };
  token?: string;
  code?: string;
  message?: string;
  error?: string;
  twoFactorRedirect?: boolean;
  backupCodes?: string[];
};

/** The session a response signs the person in to. */
const openedBy = (auth: Auth, response: Response) => {
  const cookie = response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return auth.api.getSession({ headers: new Headers({ cookie }) });
};

export async function handleAuth(
  request: Request,
  ip: string | undefined,
  deps: {
    db: Db;
    auth: Auth;
    config: MailConfig & { baseUrl: string; rateLimit: boolean };
    withinReach: ReturnType<typeof atMost>;
    worthSaving: ReturnType<typeof worthRecording>;
  },
) {
  const { db, auth, config } = deps;
  const route = new URL(request.url).pathname.replace("/api/auth", "");
  const type = Object.hasOwn(ROUTES, route) ? ROUTES[route as keyof typeof ROUTES] : null;
  if (!type || request.method !== "POST") return json(404, { error: "Not found" });
  // Before anything is read or saved, so a flood costs us as little as possible.
  if (config.rateLimit && !deps.withinReach(networkOf(ip))) {
    return json(429, { error: "That's a lot of requests at once. Wait a minute, then try again." });
  }

  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  headers.delete("content-length");
  const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input || typeof input !== "object") return json(400, { error: "Send JSON" });
  const email = text(input.email).trim().toLowerCase();

  const current =
    type === "sign_out" || PASSWORD_AGAIN.includes(type) || CODES.includes(type)
      ? await auth.api.getSession({ headers })
      : null;
  if (RECENT.includes(type) && current && !(await core.confirmedRecently(db, current.session.id))) {
    return json(403, CONFIRM);
  }

  // Counted per account as well as per address, because guesses can come from many addresses.
  let guarded: string | null = null;
  if (type === "sign_in") guarded = `sign-in:${email}`;
  else if (PASSWORD_AGAIN.includes(type)) guarded = `password:${current?.user.id ?? ip}`;
  // Before signing in, Better Auth counts wrong codes itself.
  else if (CODES.includes(type) && current) guarded = `code:${current.user.id}`;

  // Pass on only what we use, so nobody can ask for an option we don't offer, such as skipping codes for a month.
  const code = text(input.code).trim();
  let body: Record<string, unknown> = input;
  // A new password always ends every other session.
  if (type === "password_changed") body = { ...input, revokeOtherSessions: true };
  else if (type === "two_step_code") body = { code: code.replace(/\s/g, "") };
  else if (type === "backup_code") body = { code };
  else if (PASSWORD_AGAIN.includes(type)) body = { password: text(input.password) };

  const before = type === "password_changed" && current ? await core.confirmationOf(db, current.session.id) : null;

  let response: Response;
  if (guarded && !(await core.withinLimit(db, guarded, { max: 10, minutes: 15 }))) {
    response = json(429, { error: "Too many tries. Wait 15 minutes, then try again." });
  } else {
    response = await auth.handler(new Request(request.url, { method: "POST", headers, body: JSON.stringify(body) }));
  }
  let answer = (await response
    .clone()
    .json()
    .catch(() => null)) as Answer | null;

  // Someone who watched a code being typed could use it again while it's still valid.
  if (response.ok && type === "two_step_code") {
    const userId = current?.user.id ?? answer?.user?.id;
    if (!(await core.withinLimit(db, `used-code:${userId}:${body.code}`, { max: 1, minutes: 3 }))) {
      if (!current && answer?.token) await (await auth.$context).internalAdapter.deleteSession(answer.token);
      answer = {
        error: `That code was already used. ${current ? "Wait for the next one." : "Sign in with the next one."}`,
      };
      response = json(401, answer);
    }
  }
  if (response.ok && guarded) await core.clearLimit(db, guarded);

  // Changing the password opens a new session. Knowing the password doesn't stand in for a code.
  if (response.ok && type === "password_changed") {
    const now = await openedBy(auth, response);
    if (!before || !now) throw new Error("No session after changing the password");
    await core.keepConfirmation(db, now.session.id, before);
  }

  const turnedOn = type === "two_step_code" && !!current && !current.user.twoFactorEnabled;
  if (response.ok && current && CODES.includes(type)) {
    // Turning it on replaces the session, so read whichever one the person now has.
    const now = response.headers.getSetCookie().length ? await openedBy(auth, response) : current;
    if (now) {
      await core.confirmSession(db, now.session.id);
      // The others were opened with only a password.
      if (turnedOn) {
        await core.endOtherSessions(db, { id: now.session.id, userId: now.user.id });
        await core.endTwoStepSkip(db, now.user.id);
      }
    }
  }
  if (response.ok && current && (type === "two_step_off" || turnedOn)) {
    const mail = (turnedOn ? twoStepOnEmail : twoStepOffEmail)({ to: current.user.email, baseUrl: config.baseUrl });
    void sendMail(mail, config).catch((error) => logError("mail", error));
  }

  const twoStep = answer?.twoFactorRedirect === true;
  const event: core.SecurityEvent = {
    type: turnedOn ? "two_step_on" : type,
    ok: response.ok,
    userId: current?.user.id ?? answer?.user?.id,
    // People sometimes type a password here by mistake, so keep only what looks like an address.
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
    ip,
    userAgent: headers.get("user-agent") ?? undefined,
    detail: response.ok ? (twoStep ? "password only, code still needed" : undefined) : String(response.status),
  };
  const nobodyLeft = type === "sign_out" && !current;
  if (!nobodyLeft && deps.worthSaving(event)) {
    await core.recordSecurityEvent(db, event).catch((error) => logError("security-event", error));
  }
  if (!response.ok) {
    const error = MESSAGES[answer?.code ?? ""] ?? answer?.error ?? answer?.message ?? "Request refused";
    return json(response.status, { error, code: answer?.code }, new Headers(response.headers));
  }
  // The session belongs in the cookie only, so don't repeat its token where a script could read it.
  return json(
    200,
    {
      ok: true,
      ...(twoStep ? { twoStep } : {}),
      ...(type === "backup_codes_replaced" ? { backupCodes: answer?.backupCodes } : {}),
    },
    new Headers(response.headers),
  );
}
