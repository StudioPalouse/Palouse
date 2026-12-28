import { type Me, RESERVED_SLUGS } from "@palouse/schemas";
import { currentOrg, queries, queryClient } from "./api.ts";

/**
 * Pages of an organization live under its name, as in /ridgeline/findings. Links and routes leave that part out:
 * the router takes it off when it reads an address and puts it back when it writes one.
 */
const first = (path: string) => path.split(/[/?#]/)[1] ?? "";
/** Outside any organization, such as signing in. */
const DOORS = new Set(["sign-in", "sign-up", "forgot-password", "reset-password", "invite", "welcome", "two-step"]);
DOORS.add("no-organization");
// Where agents send people.
DOORS.add("oauth");

/** The organization an address names, if it names one. */
export const inAddress = (path: string) => {
  const name = first(path);
  return name && !RESERVED_SLUGS.has(name) ? name : null;
};
export function withoutOrg(url: URL) {
  const name = inAddress(url.pathname);
  if (name) url.pathname = url.pathname.slice(name.length + 1) || "/";
  return url;
}
export function addressOutput(url: URL) {
  const me = queryClient.getQueryData<Me>(queries.me.queryKey);
  const slug = me && currentOrg.pick(me.organizations)?.slug;
  if (slug && !DOORS.has(first(url.pathname))) url.pathname = `/${slug}${url.pathname === "/" ? "" : url.pathname}`;
  return url;
}
