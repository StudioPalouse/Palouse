import type {
  Classification,
  OwnerKind,
  RiskTier,
  Role,
  SystemDetails,
  SystemKind,
  SystemStatus,
} from "@palouse/schemas";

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
export const OWNER_LABEL: Record<OwnerKind, string> = {
  business: "Business owner",
  technical: "Technical owner",
  admin: "System admin",
  champion: "Champion",
};
export const LIFECYCLE_LABEL: Record<SystemDetails["lifecycle"], string> = {
  evaluating: "Evaluating",
  pilot: "Pilot",
  active: "Active",
  sunsetting: "Being phased out",
  retired: "Retired",
};
export const CRITICALITY_LABEL: Record<SystemDetails["criticality"], string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};
export const SYSTEM_STATUS_LABEL: Record<SystemStatus, string> = {
  operational: "Working",
  degraded: "Having problems",
  outage: "Down",
  maintenance: "Maintenance",
};
/** Systems and services are the same kind of record, with a list each. */
export const KIND_PATH: Record<SystemKind, "/systems/$id" | "/services/$id"> = {
  system: "/systems/$id",
  service: "/services/$id",
};

const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });
const plainDay = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const moment = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });
export const formatDay = (iso: string) => day.format(new Date(iso));
/** For dates with no time, which would otherwise shift by a day west of UTC. */
export const formatPlainDay = (date: string) => plainDay.format(new Date(date));
export const formatMoment = (iso: string) => moment.format(new Date(iso));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
