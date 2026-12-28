// AI governance: people deciding which AI tools the company may use. The AI review of code is something else.

/** For AI tools, from least to most risk. Apps have risk tiers. */
export const RISK_LEVELS = ["low", "medium", "high"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];
export const RISK_LEVEL_LABEL: Record<RiskLevel, string> = { low: "Low", medium: "Medium", high: "High" };
export const riskAtLeast = (level: RiskLevel, lowest: RiskLevel) =>
  RISK_LEVELS.indexOf(level) >= RISK_LEVELS.indexOf(lowest);

export const AI_REQUEST_KINDS = ["new_tool", "feature", "agent"] as const;
export type AiRequestKind = (typeof AI_REQUEST_KINDS)[number];
export const AI_REQUEST_KIND_LABEL: Record<AiRequestKind, string> = {
  new_tool: "New tool",
  feature: "AI feature in a system you have",
  agent: "Agent",
};
export const AI_REQUEST_STATUSES = ["in_review", "changes_requested", "approved", "rejected", "withdrawn"] as const;
export type AiRequestStatus = (typeof AI_REQUEST_STATUSES)[number];
export const AI_REQUEST_STATUS_LABEL: Record<AiRequestStatus, string> = {
  in_review: "Waiting for a decision",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};
export const AI_STEP_STATUSES = ["waiting", "active", "approved", "rejected"] as const;
export type AiStepStatus = (typeof AI_STEP_STATUSES)[number];
export const AI_STEP_STATUS_LABEL: Record<AiStepStatus, string> = {
  waiting: "Not started",
  active: "Deciding now",
  approved: "Approved",
  rejected: "Rejected",
};
export const AI_EVENT_TYPES = [
  "submitted",
  "resubmitted",
  "comment",
  "approved",
  "changes_requested",
  "rejected",
  "withdrawn",
] as const;
export type AiEventType = (typeof AI_EVENT_TYPES)[number];
export const STAGE_RULES = ["any", "all"] as const;
export type StageRule = (typeof STAGE_RULES)[number];
export const STAGE_RULE_LABEL: Record<StageRule, string> = {
  any: "One approval is enough",
  all: "Everyone has to approve",
};

export const CAPABILITY_RULINGS = ["approved", "restricted", "prohibited"] as const;
export type CapabilityRuling = (typeof CAPABILITY_RULINGS)[number];
export const CAPABILITY_RULING_LABEL: Record<CapabilityRuling, string> = {
  approved: "Approved",
  restricted: "Restricted",
  prohibited: "Prohibited",
};
export const ROLLOUT_STATUSES = ["not_started", "piloting", "adopted", "paused"] as const;
export type RolloutStatus = (typeof ROLLOUT_STATUSES)[number];
export const ROLLOUT_STATUS_LABEL: Record<RolloutStatus, string> = {
  not_started: "Not started",
  piloting: "Piloting",
  adopted: "Adopted",
  paused: "Paused",
};

export const TRAINING_ANSWERS = ["unknown", "no", "yes"] as const;
export type TrainingAnswer = (typeof TRAINING_ANSWERS)[number];
export const TRAINING_ANSWER_LABEL: Record<TrainingAnswer, string> = { unknown: "Not sure", no: "No", yes: "Yes" };
export const TRAINING_QUESTION = "Does the vendor train its models on your data?";
/** The yes-or-no questions. The question about training has a third answer. */
export const RISK_QUESTIONS = {
  personalData: "Will it use personal data about employees, customers or the public?",
  confidentialData:
    "Will it use confidential business data, such as financials, contracts, source code or customer records?",
  writeAccess: "Can it take actions in other systems, such as sending messages, changing records or running code?",
  autonomous: "Can it act without a person checking each action?",
  customerFacing: "Will customers or the public see what it produces?",
  peopleDecisions: "Will it help decide things about people, such as hiring, performance, credit or eligibility?",
} as const;
export type RiskQuestion = keyof typeof RISK_QUESTIONS;
export type RiskAnswers = Record<RiskQuestion, boolean> & { trainsOnData: TrainingAnswer };

/** Works out the risk level from the answers, and says why. */
export function assessRisk(answers: RiskAnswers): { level: RiskLevel; reasons: string[] } {
  const { personalData, confidentialData, writeAccess, autonomous, customerFacing, peopleDecisions } = answers;
  const { trainsOnData } = answers;
  const sensitive = personalData || confidentialData;
  const when = (pairs: [boolean, string][]) => pairs.filter(([yes]) => yes).map(([, reason]) => reason);
  const high = when([
    [peopleDecisions, "It helps decide things about people"],
    [writeAccess && autonomous, "It acts in other systems without a person checking"],
    [sensitive && trainsOnData === "yes", "The vendor may train its models on sensitive data"],
    [sensitive && trainsOnData === "unknown", "It uses sensitive data, and nobody knows if the vendor trains on it"],
  ]);
  const medium = when([
    [personalData, "It uses personal data"],
    [confidentialData, "It uses confidential data"],
    [writeAccess, "It can take actions in other systems"],
    [autonomous, "It acts without a person checking each action"],
    [customerFacing, "Customers or the public see what it produces"],
    [trainsOnData === "yes", "The vendor trains its models on your data"],
  ]);
  if (high.length) return { level: "high", reasons: [...high, ...medium] };
  if (medium.length) return { level: "medium", reasons: medium };
  return { level: "low", reasons: ["No sensitive data, no actions in other systems, and a person checks its work"] };
}
