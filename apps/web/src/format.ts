import type { Classification, ReviewStatus, RiskTier, Role, SystemKind } from "@palouse/schemas";

export {
  AI_REQUEST_KIND_LABEL,
  AI_REQUEST_STATUS_LABEL,
  AI_STEP_STATUS_LABEL,
  ARTIFACT_STATUS_LABEL,
  ARTIFACT_TYPE_LABEL,
  CAPABILITY_RULING_LABEL,
  CRITICALITY_LABEL,
  IMPACT_LABEL,
  INCIDENT_STATUS_LABEL,
  LIFECYCLE_LABEL,
  OWNER_LABEL,
  RISK_LEVEL_LABEL,
  ROLLOUT_STATUS_LABEL,
  STAGE_RULE_LABEL,
  SYSTEM_STATUS_LABEL,
  TRAINING_ANSWER_LABEL,
  USE_CASE_STATUS_LABEL,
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
/** What a list says about something that isn't approved. */
export const REVIEW_LABEL: Record<ReviewStatus, string | null> = {
  pending: "Waiting for review",
  approved: null,
  declined: "Declined, and only you can see it",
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
