import { type LookupAddress, type LookupOptions, lookup } from "node:dns";
import { type ClientRequest, request as http, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request as https, type RequestOptions } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Reads a public https address that a person typed, or that a page they typed points to. This must never become a way
 * into the network Palouse runs in, so it only uses port 443 (and 80, for a caller that asks to see what plain http
 * does), and every address that a name leads to has to be public.
 * That's checked as each connection is made, which covers redirects and names that change what they point to.
 * Anything that opens an address from a person goes through here.
 */

const blocked = new BlockList();
const RESERVED: Record<"ipv4" | "ipv6", [network: string, prefix: number][]> = {
  ipv4: [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    // Where clouds keep a server's own credentials.
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4],
    // Azure's address for the machine it runs on. It looks public.
    ["168.63.129.16", 32],
  ],
  ipv6: [
    ["::", 96],
    // These carry an IPv4 address inside: translated, NAT64, Teredo and 6to4.
    ["::ffff:0:0:0", 96],
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["2001::", 32],
    ["2002::", 16],
    ["100::", 64],
    ["2001:db8::", 32],
    ["3fff::", 20],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8],
  ],
};
for (const family of ["ipv4", "ipv6"] as const) {
  for (const [network, prefix] of RESERVED[family]) blocked.addSubnet(network, prefix, family);
}

/** Whether Palouse must stay away from an address. Anything that isn't an address counts too. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  // An IPv4 address written as IPv6 is checked as the IPv4 address it is.
  return family === 0 || blocked.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Something about the address or the answer isn't allowed. */
export class Refused extends Error {}
/** It leads somewhere that isn't on the public internet. */
export class NotPublic extends Refused {}

type Resolve = (
  hostname: string,
  options: LookupOptions & { all: true },
  done: (error: NodeJS.ErrnoException | null, found: LookupAddress[]) => void,
) => void;
/** The connection goes to the addresses this gives back, so what was checked is what's used. */
const publicLookup =
  (resolve: Resolve): LookupFunction =>
  (hostname, options, done) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, "");
      const [first] = addresses;
      if (!first || addresses.some((a) => isPrivateAddress(a.address))) {
        return done(new NotPublic(`${hostname} isn't a public address`), "");
      }
      if (options.all) return done(null, addresses);
      done(null, first.address, first.family);
    });
  };

export type Page = { status: number; url: string; contentType: string; body: Buffer };
export type Answer = Page & {
  headers: IncomingHttpHeaders;
  /** Where it wanted to go next, when that wasn't followed. */
  location: string | null;
};
export type Options = { maxBytes?: number; timeoutMs?: number; accept?: string; redirects?: number };
export type MoreOptions = Options & {
  method?: "GET" | "HEAD";
  userAgent?: string;
  /** Also allows http on port 80. */
  plain?: boolean;
  /** Whether to go where an answer points. Without it, every redirect is followed. */
  follow?: (to: URL, from: URL) => boolean;
  signal?: AbortSignal;
};
export type SafeGet = (url: string, options?: Options) => Promise<Page>;
export type SafeRequest = (url: string, options?: MoreOptions) => Promise<Answer>;

type Send = (target: URL, options: RequestOptions, done: (res: IncomingMessage) => void) => ClientRequest;
const overNetwork: Send = (target, options, done) =>
  (target.protocol === "http:" ? http : https)(target, options, done);

function assertAllowed(target: URL, plain: boolean) {
  if (!(target.protocol === "https:" || (plain && target.protocol === "http:")) || target.port) {
    throw new Refused(plain ? "Only ports 80 and 443 are allowed" : "Only https on port 443 is allowed");
  }
  if (target.username || target.password) throw new Refused("The address can't hold a username or password");
  const host = target.hostname.replace(/^\[|\]$/g, "");
  // An address that's already a number is never looked up.
  if (isIP(host) && isPrivateAddress(host)) throw new NotPublic(`${host} isn't a public address`);
}

/** Tests put their own name server and network in. Everyone else uses `safeRequest` or `safeGet`. */
export function createSafeRequest({ resolve = lookup as Resolve, send = overNetwork } = {}): SafeRequest {
  /** One request, without following a redirect. */
  const once = (target: URL, method: string, maxBytes: number, signal: AbortSignal, headers: Record<string, string>) =>
    new Promise<Answer>((done, reject) => {
      const req = send(
        target,
        // A connection of its own, so it can't reuse one that wasn't checked.
        { method, lookup: publicLookup(resolve), agent: false, signal, headers },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size <= maxBytes) return void chunks.push(chunk);
            // Said here too, because an answer that came all at once still ends normally after this.
            const tooLarge = new Refused("The answer is too large");
            reject(tooLarge);
            req.destroy(tooLarge);
          });
          res.on("error", reject);
          res.on("end", () =>
            done({
              status: res.statusCode ?? 0,
              url: target.href,
              contentType: (res.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "",
              body: Buffer.concat(chunks),
              headers: res.headers,
              location: res.headers.location ?? null,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });

  return async (url, options = {}) => {
    const { maxBytes = 512 * 1024, timeoutMs = 5_000, accept = "*/*", redirects = 3, plain = false } = options;
    // For all of it, redirects included, so a server that sends a byte at a time can't hold on.
    const time = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([time, options.signal]) : time;
    const headers = { accept, "user-agent": options.userAgent ?? "Palouse" };
    let target = new URL(url);
    for (let left = redirects; ; left--) {
      assertAllowed(target, plain);
      const answer = await once(target, options.method ?? "GET", maxBytes, signal, headers);
      if (answer.status < 300 || answer.status > 399 || !answer.location) return { ...answer, location: null };
      const next = URL.parse(answer.location, target.href);
      if (!next) throw new Refused("It redirects to something that isn't an address");
      if (options.follow && !options.follow(next, target)) return { ...answer, location: next.href };
      if (left <= 0) throw new Refused("Too many redirects");
      target = next;
    }
  };
}

export const safeRequest = createSafeRequest();
export const safeGet: SafeGet = safeRequest;
