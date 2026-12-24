import type { Classification, RiskTier, Role } from "@palouse/schemas";

export const TIER_LABEL: Record<RiskTier, string> = {
  personal: "Personal",
  team: "Team",
  "business-critical": "Business-critical",
};
export const CLASS_LABEL: Record<Classification, string> = {
  public: "Public",
  internal: "Internal",
  confidential: "Confidential",
  regulated: "Regulated",
};
export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", reviewer: "Reviewer", member: "Member" };

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const plainDay = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const moment = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
export const formatDay = (iso: string) => day.format(new Date(iso));
/** For dates with no time, which would otherwise shift by a day west of UTC. */
export const formatPlainDay = (date: string) => plainDay.format(new Date(date));
export const formatMoment = (iso: string) => moment.format(new Date(iso));
/** The highest of some version numbers. */
export const newest = (versions: string[]) =>
  versions.reduce((a, b) => (a.localeCompare(b, "en", { numeric: true }) < 0 ? b : a), "");
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
