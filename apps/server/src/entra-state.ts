import { randomBytes } from "node:crypto";
import { open, seal } from "./sealed.ts";

type Consent = { organizationId: string; userId: string };
type SignIn = Consent & { tenantId: string; nonce: string };
const MINUTES = 60 * 1000;
const LASTS = 15 * MINUTES;

/**
 * Travels through Microsoft and back while an admin connects it, twice. First they approve Palouse for a tenant, and
 * then they sign in to it, to prove that it's theirs. Both are signed and name the person, so nobody can finish a
 * connection that someone else started, and each has its own purpose, so the first can't stand in for the second.
 */
export const sealConsent = (state: Consent, secret: string, now = Date.now()) =>
  seal("entra-consent", state, secret, now + LASTS);
export const openConsent = (sealed: string | undefined, secret: string, now = Date.now()) =>
  open<Consent>("entra-consent", sealed, secret, now);

export const newNonce = () => randomBytes(16).toString("base64url");
export const sealSignIn = (state: SignIn, secret: string, now = Date.now()) =>
  seal("entra-sign-in", state, secret, now + LASTS);
export const openSignIn = (sealed: string | undefined, secret: string, now = Date.now()) =>
  open<SignIn>("entra-sign-in", sealed, secret, now);
