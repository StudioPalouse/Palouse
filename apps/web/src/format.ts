import {
  amountText,
  type Classification,
  type Cost,
  decimalsOf,
  type ReviewStatus,
  type RiskTier,
  type Role,
  type SystemKind,
} from "@palouse/schemas";

export {
  AI_REQUEST_KIND_LABEL,
  AI_REQUEST_STATUS_LABEL,
  AI_STEP_STATUS_LABEL,
  ARTIFACT_STATUS_LABEL,
  ARTIFACT_TYPE_LABEL,
  CAPABILITY_RULING_LABEL,
  COST_PERIOD_LABEL,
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
/** Where the person is, written as 2026-12-31. */
export const today = () => new Date().toLocaleDateString("en-CA");
/** The last day to tell the vendor, for a renewal date and how many days it needs. */
export const noticeBy = (date: string, days: number) =>
  new Date(Date.parse(date) - days * 86_400_000).toISOString().slice(0, 10);
/** "$1,200.50 a year". Cents show only when there are some. */
export function formatCost({ amount, currency, period }: Cost) {
  const decimals = amount % 10 ** decimalsOf(currency) ? decimalsOf(currency) : 0;
  const money = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return `${money.format(Number(amountText({ amount, currency })))} a ${period}`;
}
export const formatMoment = (iso: string) => moment.format(new Date(iso));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
