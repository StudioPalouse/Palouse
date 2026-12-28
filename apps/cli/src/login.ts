import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Problem } from "./problem.ts";

export type Login = { url: string; token: string };
export const HOSTED = "https://app.palouse.ai";
const windows = process.platform === "win32";
const settings = (windows ? process.env.APPDATA : process.env.XDG_CONFIG_HOME) || join(homedir(), ".config");
export const LOGIN_FILE = join(settings, "palouse", "login.json");

/** The address of a Palouse. A token goes with every request, so only over https, or to this computer. */
export function addressOf(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Problem(`"${text}" isn't an address. It looks like ${HOSTED}.`);
  }
  const here = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && here)) {
    throw new Problem("Use an https address, so nobody on the way can read your token.");
  }
  return url.origin;
}

export async function saveLogin(login: Login) {
  await mkdir(dirname(LOGIN_FILE), { recursive: true, mode: 0o700 });
  // Under another name first, so it's never readable by others and never half written.
  const part = `${LOGIN_FILE}.${process.pid}`;
  await writeFile(part, `${JSON.stringify(login)}\n`, { mode: 0o600 });
  await chmod(part, 0o600);
  await rename(part, LOGIN_FILE);
}

/** From the environment, or from the file that `palouse login` writes. */
export async function readLogin(asked: string | undefined): Promise<Login> {
  const token = process.env.PALOUSE_TOKEN;
  const wanted = asked ?? process.env.PALOUSE_URL;
  if (token) return { url: addressOf(wanted ?? HOSTED), token };
  const text = await readFile(LOGIN_FILE, "utf8").catch(() => null);
  if (text === null) throw new Problem("Sign in first: run palouse login, or set PALOUSE_TOKEN.");
  if (!windows && (await stat(LOGIN_FILE)).mode & 0o077) {
    throw new Problem(`Other people on this computer can read your token. Run: chmod 600 ${LOGIN_FILE}`);
  }
  let saved: Partial<Login>;
  try {
    saved = JSON.parse(text);
  } catch {
    saved = {};
  }
  if (typeof saved.url !== "string" || typeof saved.token !== "string") {
    throw new Problem("Your saved sign-in can't be read. Run palouse login again.");
  }
  // One Palouse's token is never sent to another.
  if (wanted !== undefined && addressOf(wanted) !== saved.url) {
    throw new Problem(`You're signed in to ${saved.url}. Run palouse login --url ${addressOf(wanted)} to change that.`);
  }
  return { url: addressOf(saved.url), token: saved.token };
}
