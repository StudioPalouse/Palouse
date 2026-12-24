import * as core from "@palouse/core";
import type { Db } from "@palouse/db";
import { type Auth, CLIENT_IP_HEADER } from "./auth.ts";
import { logError } from "./log.ts";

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
} as const;

const json = (status: number, body: object, headers = new Headers()) => {
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status, headers });
};
const text = (value: unknown) => (typeof value === "string" ? value : "");

export async function handleAuth(request: Request, ip: string | undefined, deps: { db: Db; auth: Auth }) {
  const { db, auth } = deps;
  const route = new URL(request.url).pathname.replace("/api/auth", "");
  const type = Object.hasOwn(ROUTES, route) ? ROUTES[route as keyof typeof ROUTES] : null;
  if (!type || request.method !== "POST") return json(404, { error: "Not found" });

  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  headers.delete("content-length");
  const input = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input || typeof input !== "object") return json(400, { error: "Send JSON" });
  const email = text(input.email).trim().toLowerCase();

  const session = type === "sign_out" || type === "password_changed" ? await auth.api.getSession({ headers }) : null;
  // Counted per account as well as per address, because guesses can come from many addresses.
  const guarded =
    type === "sign_in" ? `sign-in:${email}` : type === "password_changed" ? `password:${session?.user.id ?? ip}` : null;
  let response: Response;
  if (guarded && !(await core.withinLimit(db, guarded, { max: 10, minutes: 15 }))) {
    response = json(429, { error: "Too many tries. Wait 15 minutes, then try again." });
  } else {
    // A new password always ends every other session.
    const body = type === "password_changed" ? { ...input, revokeOtherSessions: true } : input;
    response = await auth.handler(new Request(request.url, { method: "POST", headers, body: JSON.stringify(body) }));
  }
  if (response.ok && guarded) await core.clearLimit(db, guarded);

  const answer = (await response
    .clone()
    .json()
    .catch(() => null)) as { user?: { id?: string }; message?: string; error?: string } | null;
  await core
    .recordSecurityEvent(db, {
      type,
      ok: response.ok,
      userId: session?.user.id ?? answer?.user?.id,
      // People sometimes type a password here by mistake, so keep only what looks like an address.
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : undefined,
      ip,
      userAgent: headers.get("user-agent") ?? undefined,
      detail: response.ok ? undefined : String(response.status),
    })
    .catch((error) => logError("security-event", error));
  // The session belongs in the cookie only, so don't repeat its token where a script could read it.
  return response.ok
    ? json(200, { ok: true }, new Headers(response.headers))
    : json(
        response.status,
        { error: answer?.error ?? answer?.message ?? "Request refused" },
        new Headers(response.headers),
      );
}
