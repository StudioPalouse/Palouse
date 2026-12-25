import { createHmac, timingSafeEqual } from "node:crypto";

const sign = (purpose: string, payload: string, secret: string) =>
  createHmac("sha256", secret).update(`${purpose}:${payload}`).digest("base64url");

/** Signed text that carries its own data and end date. The purpose keeps one kind from being used as another. */
export function seal(purpose: string, data: object, secret: string, expires: number) {
  const payload = Buffer.from(JSON.stringify({ ...data, expires })).toString("base64url");
  return `${payload}.${sign(purpose, payload, secret)}`;
}

export function open<T>(purpose: string, sealed: string | undefined, secret: string, now = Date.now()): T | null {
  const [payload = "", signature = ""] = (sealed ?? "").split(".");
  const [given, expected] = [Buffer.from(signature), Buffer.from(sign(purpose, payload, secret))];
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const { expires, ...data } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return expires > now ? (data as T) : null;
}
