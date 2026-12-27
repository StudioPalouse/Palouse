import { type LookupAddress, lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/**
 * Reads a public https address that a person typed, or that a page they typed points to. This must never become a way
 * into the network Palouse runs in, so it only uses port 443, and every address that a name leads to has to be public.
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

const publicLookup: LookupFunction = (hostname, options, done) => {
  lookup(hostname, { ...options, all: true }, (error, found) => {
    if (error) return done(error, "");
    const addresses = found as LookupAddress[];
    const [first] = addresses;
    if (!first || addresses.some((a) => isPrivateAddress(a.address))) {
      return done(new Refused(`${hostname} isn't a public address`), "");
    }
    if (options.all) return done(null, addresses);
    done(null, first.address, first.family);
  });
};

export type Page = { status: number; url: string; contentType: string; body: Buffer };
export type Options = { maxBytes?: number; timeoutMs?: number; accept?: string; redirects?: number };
export type SafeGet = (url: string, options?: Options) => Promise<Page>;

/** One request, without following a redirect. */
function getOnce(target: URL, { maxBytes, accept, signal }: { maxBytes: number; accept: string; signal: AbortSignal }) {
  return new Promise<Page & { location: string | undefined }>((resolve, reject) => {
    const req = request(
      target,
      {
        lookup: publicLookup,
        // A connection of its own, so it can't reuse one that wasn't checked.
        agent: false,
        signal,
        headers: { accept, "user-agent": "Palouse" },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) req.destroy(new Refused("The answer is too large"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            url: target.href,
            contentType: (res.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "",
            body: Buffer.concat(chunks),
            location: res.headers.location,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

export const safeGet: SafeGet = async (
  url,
  { maxBytes = 512 * 1024, timeoutMs = 5_000, accept = "*/*", redirects = 3 } = {},
) => {
  // For all of it, redirects included, so a server that sends a byte at a time can't hold on.
  const signal = AbortSignal.timeout(timeoutMs);
  let target = new URL(url);
  for (let left = redirects; ; left--) {
    if (target.protocol !== "https:" || target.port) throw new Refused("Only https on port 443 is allowed");
    if (target.username || target.password) throw new Refused("The address can't hold a username or password");
    const host = target.hostname.replace(/^\[|\]$/g, "");
    // An address that's already a number is never looked up.
    if (isIP(host) && isPrivateAddress(host)) throw new Refused(`${host} isn't a public address`);
    const { location, ...page } = await getOnce(target, { maxBytes, accept, signal });
    if (page.status < 300 || page.status > 399 || !location) return page;
    if (left <= 0) throw new Refused("Too many redirects");
    target = new URL(location, target);
  }
};
