import { AppError } from "./errors.ts";

/** For text that a person writes and others read. A key pasted by mistake must not get in. */
const SECRET =
  /-----BEGIN [A-Z ]*PRIVATE KEY|\b(sk|rk|pk)_live_\w{10}|\bsk-[\w-]{20}|\bgh[pousr]_\w{20}|\bgithub_pat_\w{20}|\bAKIA[0-9A-Z]{16}|\bxox[abprs]-[\w-]{10}|\bsb_secret_\w{10}|\bre_\w{16}|\bAIza[\w-]{30}|\beyJ[\w-]{10,2000}\.eyJ[\w-]{10}|\bpalouse_[\w-]{20}|:\/\/[^\s:/@]{1,100}:[^\s:/@]{1,200}@/;

export function refuseSecrets(...texts: (string | null | undefined)[]) {
  if (texts.some((text) => text && SECRET.test(text))) {
    throw new AppError(400, "This looks like it has a password or key in it. Say where to find it instead.");
  }
}
