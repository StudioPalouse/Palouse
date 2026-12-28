import type { Login } from "./login.ts";
import { Problem } from "./problem.ts";

export type App = { id: string; name: string; canEdit: boolean };
export type Scan = {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  step: string | null;
  error: string | null;
  notes: string[];
  uploadHash: string | null;
};
export type Finding = { severity: string; title: string; path: string; line: number | null };

/** Names and paths come from other people's code, and a terminal obeys some characters. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: those are the ones to take out
export const plain = (text: string) => text.replace(/[\0-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ");

export function connect({ url, token }: Login) {
  return async function call<T>(method: "GET" | "POST", path: string, body?: Blob): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${url}/api/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/zip" } : {}) },
        ...(body ? { body } : {}),
        // It would take the token along.
        redirect: "error",
      });
    } catch {
      throw new Problem(`Can't reach Palouse at ${url}. Check the address and your connection.`);
    }
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (res.status === 401)
      throw new Problem("Palouse doesn't accept this token. Make a new one on your account page.");
    if (!res.ok || !data)
      throw new Problem(plain(data?.error ?? `Palouse at ${url} answered ${res.status}. Try again.`));
    return data;
  };
}
export type Call = ReturnType<typeof connect>;
