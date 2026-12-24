import { createHmac, timingSafeEqual } from "node:crypto";

type State = { organizationId: string; userId: string };
const MINUTES = 60 * 1000;

const sign = (payload: string, secret: string) =>
  createHmac("sha256", secret).update(`github-state:${payload}`).digest("base64url");

/**
 * Travels through GitHub and back while an admin connects it. It's signed and
 * names the person, so nobody can finish a connection that someone else started.
 */
export function sealState(state: State, secret: string, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ ...state, expires: now + 30 * MINUTES })).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

export function openState(sealed: string | undefined, secret: string, now = Date.now()): State | null {
  const [payload = "", signature = ""] = (sealed ?? "").split(".");
  const [given, expected] = [Buffer.from(signature), Buffer.from(sign(payload, secret))];
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const { expires, ...state } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return expires > now ? state : null;
}
