import { open, seal } from "./sealed.ts";

type State = { organizationId: string; userId: string };
const MINUTES = 60 * 1000;

/**
 * Travels through GitHub and back while an admin connects it. It's signed and
 * names the person, so nobody can finish a connection that someone else started.
 */
export const sealState = (state: State, secret: string, now = Date.now()) =>
  seal("github-state", state, secret, now + 30 * MINUTES);
export const openState = (sealed: string | undefined, secret: string, now = Date.now()) =>
  open<State>("github-state", sealed, secret, now);
