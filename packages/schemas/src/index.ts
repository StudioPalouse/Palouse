import { z } from "zod";
import {
  AI_REQUEST_KINDS,
  type AiEventType,
  type AiRequestKind,
  type AiRequestStatus,
  type AiStepStatus,
  CAPABILITY_RULINGS,
  type CapabilityRuling,
  RISK_LEVELS,
  type RiskAnswers,
  type RiskLevel,
  ROLLOUT_STATUSES,
  type RolloutStatus,
  STAGE_RULES,
  type StageRule,
  TRAINING_ANSWERS,
} from "./ai.ts";
import { type StandardRef, standardCheck } from "./checks.ts";
import { IMPORT_MAX_CHARS } from "./csv.ts";
import { COST_MAX, COST_PERIODS, CURRENCIES } from "./money.ts";
import { type OutsideScanner, outsideLabel, outsideName } from "./outside.ts";
import type {
  ApprovalRef,
  ApprovalState,
  Release,
  RuledOutDecision,
  SystemApprovalState,
  SystemNeed,
  WaiverKind,
  WaiverState,
} from "./release-rules.ts";
import { vendorKey } from "./vendor-match.ts";

export * from "./agent-files.ts";
export * from "./ai.ts";
export * from "./build-context.ts";
export * from "./checks.ts";
export * from "./csv.ts";
export * from "./design-system.ts";
export * from "./money.ts";
export * from "./outside.ts";
export * from "./release-rules.ts";
export * from "./standards.ts";
export { STARTER_STANDARDS } from "./starters.ts";
export { STANDARD_TOPICS } from "./topics.ts";
export { matchVendor, vendorKey } from "./vendor-match.ts";
export { compareVersions, packageAdvice, updateFor, versionRange } from "./versions.ts";

export const ROLES = ["admin", "reviewer", "member"] as const;
export type Role = (typeof ROLES)[number];

/** Ordered from least to most sensitive. */
export const RISK_TIERS = ["personal", "team", "business-critical"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

export const SOURCE_KINDS = ["github", "upload", "url"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const APP_STATUSES = [
  "not_scanned",
  "scanning",
  "blocked",
  "needs_review",
  "passed",
  "approved",
  "scan_failed",
  "retired",
] as const;
export type AppStatus = (typeof APP_STATUSES)[number];

export const CLASSIFICATIONS = ["public", "internal", "confidential", "regulated"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const BUILDER_TOOLS = {
  lovable: "Lovable",
  replit: "Replit",
  v0: "v0",
  bolt: "Bolt",
  cursor: "Cursor",
  "claude-code": "Claude Code",
  codex: "Codex",
  "power-apps": "Power Apps",
  retool: "Retool",
  servicenow: "ServiceNow",
  other: "Other",
  unknown: "Not known",
} as const;
export type BuilderTool = keyof typeof BUILDER_TOOLS;
const builderTool = z.enum(Object.keys(BUILDER_TOOLS) as [BuilderTool, ...BuilderTool[]]);

/** Control characters and marks that reorder text, which could make one name look like another. */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u;
/** For names that come from another tool, where there's nobody to ask to fix them. */
export const withoutHidden = (text: string) => [...text].filter((ch) => !HIDDEN.test(ch)).join("");
const name = z
  .string()
  .trim()
  .min(1, "Enter a name")
  .max(120, "Use 120 characters or fewer")
  .refine((v) => !HIDDEN.test(v), "Remove the hidden characters from the name");
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address"));

/** Only http(s), and no embedded credentials: this value becomes a link. */
export const webUrl = z
  .url({ protocol: /^https?$/, error: "Enter a web address that starts with https://" })
  .max(2000)
  .refine((value) => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password;
  }, "Remove the username and password from the address");

/** "Net Suite", "NetSuite" and "netsuite" are the same system. */
export const systemKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const systemName = name.refine((v) => systemKey(v) !== "", "Use at least one letter or number");
export const appSystemInput = z.strictObject({ name: systemName, classification: z.enum(CLASSIFICATIONS) });
export type AppSystemInput = z.infer<typeof appSystemInput>;
/** Adds a system that a scan saw in the app's code. Only a person can say how sensitive the data is. */
export const addSeenSystemInput = z.strictObject({
  key: z.string().min(1).max(200),
  classification: z.enum(CLASSIFICATIONS),
});
export type AddSeenSystemInput = z.infer<typeof addSeenSystemInput>;
export const dismissSeenSystemInput = z.strictObject({ key: z.string().min(1).max(200) });
/** Says which system a host belongs to, so every app that calls it is recognized from then on. */
export const nameHostInput = z.strictObject({
  host: z.string().min(1).max(200),
  name: systemName,
  classification: z.enum(CLASSIFICATIONS),
});
export type NameHostInput = z.infer<typeof nameHostInput>;
/** The parts of Palouse that an admin turns on. Apps, findings, policies and requests for apps are always there. */
export const MODULES = ["systems", "services", "vendors", "use_cases", "artifacts", "incidents", "ai"] as const;
export type Module = (typeof MODULES)[number];
/** The ones that are built. Only these are offered and can be turned on. */
export const READY_MODULES: Partial<Record<Module, { label: string; about: string }>> = {
  systems: {
    label: "Systems",
    about: "Keep your list of systems here, with who owns each one, where to get help and whether it's working.",
  },
  services: {
    label: "Services",
    about: "List outside services apart from systems, such as payroll, benefits or a retirement plan.",
  },
  vendors: {
    label: "Vendors",
    about: "Keep a page for each company behind your systems, with who to call there and where it posts outages.",
  },
  use_cases: {
    label: "Use cases",
    about:
      "Keep a list of what your company uses its systems for. Anyone can add one, and a system's owner reviews it.",
  },
  artifacts: {
    label: "Artifacts",
    about:
      "Keep a list of the flows, forms, bots and reports that people build on your systems. Anyone can add one, and the system's owner reviews it.",
  },
  incidents: {
    label: "Security incidents",
    about: "Record security incidents at your vendors, which of your systems they affect and what the vendor said.",
  },
  ai: {
    label: "AI governance",
    about:
      "Decide which AI tools your company may use. People ask for one, your AI council decides, and the ones it approves are listed with what each may be used for.",
  },
};
export const moduleOn = (chosen: readonly Module[], module: Module) => chosen.includes(module);
/**
 * Whether the parts that every module shares are there: Home, search, people, teams, and a page for each system that
 * something is linked to. The Systems module adds the list of systems to that, and no other module needs it.
 */
export const anyModuleOn = (chosen: readonly Module[]) => chosen.length > 0;
const readyModule = z.enum(MODULES).refine((m) => m in READY_MODULES, "This isn't ready to turn on yet");

export const SYSTEM_KINDS = ["system", "service"] as const;
export const LIFECYCLES = ["evaluating", "pilot", "active", "sunsetting", "retired"] as const;
export const CRITICALITIES = ["low", "medium", "high", "critical"] as const;
export const SUPPORT_KINDS = ["email", "form"] as const;
export const SYSTEM_STATUSES = ["operational", "degraded", "outage", "maintenance"] as const;
export type SystemKind = (typeof SYSTEM_KINDS)[number];
export type SystemStatus = (typeof SYSTEM_STATUSES)[number];
/** Each gives the same access, to that system only. */
export const OWNER_KINDS = ["business", "technical", "admin", "champion"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];
/** The words for these, on pages and in exported files. Imports read them too. */
export const OWNER_LABEL: Record<OwnerKind, string> = {
  business: "Business owner",
  technical: "Technical owner",
  admin: "System admin",
  champion: "Champion",
};
export const LIFECYCLE_LABEL: Record<(typeof LIFECYCLES)[number], string> = {
  evaluating: "Evaluating",
  pilot: "Pilot",
  active: "Active",
  sunsetting: "Being phased out",
  retired: "Retired",
};
export const CRITICALITY_LABEL: Record<(typeof CRITICALITIES)[number], string> = {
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

export const USE_CASE_STATUSES = ["idea", "active", "retired"] as const;
/** What people build on a platform. An app isn't one of these, because Palouse has apps already. */
export const ARTIFACT_TYPES = ["flow", "form", "workflow", "bot", "agent", "report", "integration", "other"] as const;
export const ARTIFACT_STATUSES = ["draft", "active", "deprecated", "retired"] as const;
/** Where something that someone sent in stands. A declined one is only there for whoever sent it. */
export const REVIEW_STATUSES = ["pending", "approved", "declined"] as const;
export const INCIDENT_STATUSES = ["investigating", "monitoring", "resolved"] as const;
export const INCIDENT_IMPACTS = ["unknown", "not_affected", "affected", "mitigated"] as const;
export type UseCaseStatus = (typeof USE_CASE_STATUSES)[number];
export type ArtifactType = (typeof ARTIFACT_TYPES)[number];
export type ArtifactStatus = (typeof ARTIFACT_STATUSES)[number];
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export type IncidentImpactLevel = (typeof INCIDENT_IMPACTS)[number];
export const USE_CASE_STATUS_LABEL: Record<UseCaseStatus, string> = {
  idea: "Idea",
  active: "Active",
  retired: "Retired",
};
export const ARTIFACT_TYPE_LABEL: Record<ArtifactType, string> = {
  flow: "Flow",
  form: "Form",
  workflow: "Workflow",
  bot: "Bot",
  agent: "Agent",
  report: "Report",
  integration: "Integration",
  other: "Other",
};
export const ARTIFACT_STATUS_LABEL: Record<ArtifactStatus, string> = {
  draft: "Draft",
  active: "Active",
  deprecated: "Being phased out",
  retired: "Retired",
};
export const INCIDENT_STATUS_LABEL: Record<IncidentStatus, string> = {
  investigating: "Investigating",
  monitoring: "Monitoring",
  resolved: "Resolved",
};
export const IMPACT_LABEL: Record<IncidentImpactLevel, string> = {
  unknown: "Not checked yet",
  not_affected: "Not affected",
  affected: "Affected",
  mitigated: "Fixed or contained",
};

export const inspectRepoInput = z.strictObject({
  repo: z.string().trim().min(1, "Paste a link to the repo").max(500),
  folder: z
    .string()
    .trim()
    .max(300)
    .transform((v) => v.replace(/^[./]+|\/+$/g, ""))
    .optional(),
});
export type InspectRepoInput = z.infer<typeof inspectRepoInput>;

/** Empty means that it isn't set. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use ${max} characters or fewer`)
    .nullable()
    .transform((v) => v || null);
/** Two ways of writing one vendor have the same key, so there has to be something to make it from. */
const vendorName = name.refine((v) => vendorKey(v) !== "", "Use at least one letter or number");
/** What the Systems module keeps about a system, besides its name. */
const systemDetails = z.strictObject({
  kind: z.enum(SYSTEM_KINDS),
  description: z.string().trim().max(2_000, "Use 2000 characters or fewer"),
  category: optionalText(100),
  /** Links it to that vendor. One that isn't listed yet is added, if an admin asked. */
  vendorName: z.union([z.literal("").transform(() => null), vendorName]).nullable(),
  url: webUrl.nullable(),
  statusPageUrl: webUrl.nullable(),
  lifecycle: z.enum(LIFECYCLES),
  criticality: z.enum(CRITICALITIES),
  /** Whether people build flows, forms or bots on it. */
  isPlatform: z.boolean(),
  /** Where to get help: an address to write to, or a page with a form. */
  support: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("email"), contact: email }),
      z.strictObject({ kind: z.literal("form"), contact: webUrl }),
    ])
    .nullable(),
  supportTeamId: z.uuid().nullable(),
  renewalDate: z.iso
    .date("Enter a date like 2027-01-31")
    .refine((v) => v >= "2000", "Enter a date after 1999")
    .nullable(),
  /** How long before the renewal date the vendor has to hear that you're leaving. */
  noticeDays: z.number().int().min(0).max(1_095, "Use 1,095 days or fewer").nullable(),
  /** The total for each period, and not for each seat. */
  cost: z
    .strictObject({
      amount: z.number().int("Give it in the currency's smallest unit, such as cents").min(0).max(COST_MAX),
      currency: z.string().refine((v) => CURRENCIES.includes(v), "Use a currency code such as USD"),
      period: z.enum(COST_PERIODS),
    })
    .nullable(),
  seats: z.number().int().min(0).max(10_000_000).nullable(),
  /** Only a link. Palouse never opens it. */
  contractUrl: webUrl
    .refine((v) => v.startsWith("https://"), "Enter a web address that starts with https://")
    .nullable(),
});
export type SystemDetailsInput = z.infer<typeof systemDetails>;
/** With combine, taking the name of another system merges the two. */
export const updateSystemInput = systemDetails
  .partial()
  .extend({ name: systemName.optional(), combine: z.boolean().optional() })
  .refine((v) => Object.keys(v).some((k) => k !== "combine"), "Nothing to change")
  .refine(
    (v) => !v.combine || (v.name !== undefined && Object.keys(v).length === 2),
    "Combine them first, then change the details",
  );
export type UpdateSystemInput = z.infer<typeof updateSystemInput>;
export const createSystemInput = systemDetails.partial().extend({ name: systemName });
export type CreateSystemInput = z.infer<typeof createSystemInput>;
export const createSystemsInput = z.strictObject({
  systems: z.array(createSystemInput).min(1, "Pick at least one").max(500, "Add 500 at a time, at most"),
});
export const systemOwnerInput = z.strictObject({ personId: z.uuid(), kind: z.enum(OWNER_KINDS) });
export type SystemOwnerInput = z.infer<typeof systemOwnerInput>;
export const systemUpdateInput = z.strictObject({
  status: z.enum(SYSTEM_STATUSES),
  message: z.string().trim().min(1, "Say what's happening").max(5_000, "Use 5,000 characters or fewer"),
});
export type SystemUpdateInput = z.infer<typeof systemUpdateInput>;
export const systemUpdatesQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20) });
/** The image itself, before it's written as text to send it. */
export const LOGO_MAX = 256 * 1024;
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const systemLogoInput = z.strictObject({
  dataUrl: z.string().regex(/^data:[^;,]*;base64,[A-Za-z0-9+/]+={0,2}$/, "Choose an image"),
});

const vendorFields = z.strictObject({
  name: vendorName,
  website: webUrl.nullable(),
  statusPageUrl: webUrl.nullable(),
  /** Where it tells customers about security problems. */
  securityUrl: webUrl.nullable(),
  /** Someone who works there, such as an account manager. */
  contactName: optionalText(120),
  contactEmail: email.nullable(),
  contactPhone: optionalText(50),
  notes: z.string().trim().max(5_000, "Use 5,000 characters or fewer"),
});
export const createVendorInput = vendorFields.partial().required({ name: true });
export type CreateVendorInput = z.infer<typeof createVendorInput>;
export const updateVendorInput = vendorFields.partial().refine((v) => Object.keys(v).length > 0, "Nothing to change");
export type UpdateVendorInput = z.infer<typeof updateVendorInput>;

const HELP_DESKS: [host: RegExp, name: string][] = [
  [/(^|\.)service-now\.com$/, "ServiceNow"],
  [/(^|\.)zendesk\.com$/, "Zendesk"],
  [/(^|\.)freshservice\.com$/, "Freshservice"],
  [/(^|\.)freshdesk\.com$/, "Freshdesk"],
  [/(^|\.)atlassian\.net$/, "Jira Service Management"],
  [/(^|\.)happyfox\.com$/, "HappyFox"],
  [/(^|\.)(halopsa|haloitsm)\.com$/, "Halo"],
  [/(^|\.)forms\.(office|microsoft)\.com$/, "Microsoft Forms"],
  [/(^|\.)docs\.google\.com$/, "Google Forms"],
];
/** Whose request form an address opens, for the ones that are easy to tell. */
export function helpDesk(address: string): string | null {
  const host = URL.parse(address)?.hostname ?? "";
  return HELP_DESKS.find(([pattern]) => pattern.test(host))?.[1] ?? null;
}
type Support = { kind: "email" | "form"; contact: string };
/** What "Get help" opens: an email with the system's name in the subject, or the form. */
export const helpLink = (system: string, { kind, contact }: Support) =>
  kind === "form" ? contact : `mailto:${contact}?subject=${encodeURIComponent(`Help with ${system}`)}`;

const appFields = z.strictObject({
  name,
  description: z.string().trim().max(500, "Use 500 characters or fewer"),
  ownerId: z.uuid().nullable(),
  teamId: z.uuid().nullable(),
  builderTool,
  deployedUrl: webUrl.nullable(),
  deployedAt: z.iso.date().nullable(),
  riskTier: z.enum(RISK_TIERS),
  systems: z.array(appSystemInput).max(50),
  /** The result of reading a repository. Links the app to that repository. */
  inspectionId: z.uuid(),
  /** The person confirms they're allowed to have this address checked. */
  urlAuthorized: z.literal(true),
});

const URL_NOT_AUTHORIZED = {
  path: ["urlAuthorized"],
  error: "Confirm that you're allowed to have this address checked",
};

export const createAppInput = appFields
  .partial()
  .required({ name: true, riskTier: true })
  /** The accepted request that this app came from. */
  .extend({
    requestId: z.uuid().optional(),
    /** The artifact that turned out to be an app. */
    artifactId: z.uuid().optional(),
  })
  .refine((v) => !v.deployedUrl || v.urlAuthorized, URL_NOT_AUTHORIZED);
export type CreateAppInput = z.infer<typeof createAppInput>;

export const updateAppInput = appFields
  .partial()
  .extend({ retired: z.boolean().optional() })
  .refine((v) => !v.deployedUrl || v.urlAuthorized, URL_NOT_AUTHORIZED);
export type UpdateAppInput = z.infer<typeof updateAppInput>;

// Asking for a new app, before anyone builds it.
const written = (max: number, message: string) =>
  z.string().trim().min(1, message).max(max, `Use ${max} characters or fewer`);
const requestFields = z.strictObject({
  name,
  purpose: written(500, "Say what it's for"),
  audience: written(200, "Say who will use it"),
  ownerId: z.uuid().nullable(),
  systems: z.array(appSystemInput).max(50),
  /** Only a link. Palouse never opens it. */
  ticketUrl: webUrl.refine((v) => v.startsWith("https://"), "Enter a web address that starts with https://").nullable(),
});
export type AppRequestInput = z.infer<typeof requestFields>;
export const createRequestInput = requestFields;
/** The version that the person was looking at, so nobody answers something that has changed since. */
const version = z.number().int().min(1);
export const updateRequestInput = requestFields.extend({ version });
export type UpdateRequestInput = z.infer<typeof updateRequestInput>;
export const answerRequestInput = z.strictObject({ version, note: written(1_000, "Write your answer first") });
export type AnswerRequestInput = z.infer<typeof answerRequestInput>;
export const decideRequestInput = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("accept"),
    version,
    riskTier: z.enum(RISK_TIERS),
    note: z.string().trim().max(1_000, "Use 1000 characters or fewer").default(""),
  }),
  z.strictObject({ decision: z.literal("ask"), version, note: written(1_000, "Write your question first") }),
  z.strictObject({ decision: z.literal("decline"), version, note: written(1_000, "Write a reason first") }),
]);
export type DecideRequestInput = z.infer<typeof decideRequestInput>;

/** A first guess from the data an app needs. A reviewer decides. */
export function likelyTier(systems: { classification: Classification }[]): RiskTier {
  const holds = (...levels: Classification[]) => systems.some((s) => levels.includes(s.classification));
  if (holds("regulated")) return "business-critical";
  return holds("internal", "confidential") ? "team" : "personal";
}

const personFields = z.strictObject({
  name,
  email: email.nullable(),
  title: optionalText(120),
  teamId: z.uuid().nullable(),
});
export const createPersonInput = personFields.partial().required({ name: true });
export type CreatePersonInput = z.infer<typeof createPersonInput>;
const NOTHING = "Nothing to change";
export const updatePersonInput = personFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdatePersonInput = z.infer<typeof updatePersonInput>;
const teamFields = z.strictObject({ name, description: z.string().trim().max(2_000, "Use 2000 characters or fewer") });
export const createTeamInput = teamFields.partial().required({ name: true });
export type CreateTeamInput = z.infer<typeof createTeamInput>;
export const updateTeamInput = teamFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdateTeamInput = z.infer<typeof updateTeamInput>;

const title = z
  .string()
  .trim()
  .min(1, "Enter a title")
  .max(200, "Use 200 characters or fewer")
  .refine((v) => !HIDDEN.test(v), "Remove the hidden characters from the title");
const long = z.string().trim().max(5_000, "Use 5,000 characters or fewer");
const ids = (max: number) => z.array(z.uuid()).max(max, `Choose ${max} at most`);
const useCaseFields = z.strictObject({
  title,
  description: long,
  businessValue: long,
  status: z.enum(USE_CASE_STATUSES),
  teamId: z.uuid().nullable(),
  systemIds: ids(50),
  artifactIds: ids(100),
});
export const createUseCaseInput = useCaseFields.partial().required({ title: true });
export type CreateUseCaseInput = z.infer<typeof createUseCaseInput>;
export const updateUseCaseInput = useCaseFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdateUseCaseInput = z.infer<typeof updateUseCaseInput>;

const artifactFields = z.strictObject({
  /** The system it's built on. */
  systemId: z.uuid(),
  name,
  type: z.enum(ARTIFACT_TYPES),
  description: long,
  url: webUrl.nullable(),
  /** What the system itself calls it. */
  externalId: optionalText(200),
  /** Only a label, such as "Production". */
  environment: optionalText(50),
  status: z.enum(ARTIFACT_STATUSES),
  ownerId: z.uuid().nullable(),
});
export const createArtifactInput = artifactFields.partial().required({ systemId: true, name: true });
export type CreateArtifactInput = z.infer<typeof createArtifactInput>;
export const updateArtifactInput = artifactFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdateArtifactInput = z.infer<typeof updateArtifactInput>;

/** The version is the one they read, so nobody approves something that has changed since. */
export const reviewInput = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("approve"), version }),
  z.strictObject({ decision: z.literal("decline"), version, note: written(2_000, "Write a reason first") }),
]);
export type ReviewInput = z.infer<typeof reviewInput>;

const incidentFields = z.strictObject({
  title,
  description: long,
  severity: z.enum(CRITICALITIES),
  status: z.enum(INCIDENT_STATUSES),
  occurredOn: z.iso.date("Enter a date").nullable(),
  vendorId: z.uuid().nullable(),
  /** Where it was announced. */
  sourceUrl: webUrl.nullable(),
  /** Numbers to look it up by, such as CVE-2026-12345. */
  references: optionalText(1_000),
});
export const createIncidentInput = incidentFields.partial().required({ title: true });
export type CreateIncidentInput = z.infer<typeof createIncidentInput>;
export const updateIncidentInput = incidentFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdateIncidentInput = z.infer<typeof updateIncidentInput>;
export const incidentImpactInput = z.strictObject({
  impact: z.enum(INCIDENT_IMPACTS),
  vendorResponse: long.default(""),
  notes: long.default(""),
});
export type IncidentImpactInput = z.input<typeof incidentImpactInput>;

const whole = z
  .number("Enter a whole number")
  .int("Enter a whole number")
  .min(0, "Enter zero or more")
  .max(10_000_000, "Enter a smaller number")
  .nullable();
const aiRequestFields = z.strictObject({
  /** What the tool is called. An approval lists it under this name. */
  title: systemName,
  vendor: z
    .union([z.literal("").transform(() => null), vendorName])
    .nullable()
    .default(null),
  url: webUrl.nullable().default(null),
  kind: z.enum(AI_REQUEST_KINDS).default("new_tool"),
  /** The system it runs in. For a new tool, one that's listed already. */
  systemId: z.uuid().nullable().default(null),
  teamId: z.uuid().nullable().default(null),
  /** What it would be allowed to do, in a line. An approval records it. */
  capability: written(300, "Say what you want to use it for"),
  businessCase: written(5_000, "Say why you need it"),
  dataDescription: long.default(""),
  expectedUsers: whole.default(null),
  estimatedCost: optionalText(200).default(null),
  personalData: z.boolean().default(false),
  confidentialData: z.boolean().default(false),
  writeAccess: z.boolean().default(false),
  autonomous: z.boolean().default(false),
  customerFacing: z.boolean().default(false),
  peopleDecisions: z.boolean().default(false),
  trainsOnData: z.enum(TRAINING_ANSWERS).default("unknown"),
});
const hasSystem = (v: { kind: AiRequestKind; systemId: string | null }) => v.kind === "new_tool" || !!v.systemId;
const NEEDS_SYSTEM = { error: "Choose the system it runs in", path: ["systemId"] };
export const createAiRequestInput = aiRequestFields.refine(hasSystem, NEEDS_SYSTEM);
export type CreateAiRequestInput = z.infer<typeof createAiRequestInput>;
/** Changes everything at once, and sends it again. */
export const updateAiRequestInput = aiRequestFields.extend({ version }).refine(hasSystem, NEEDS_SYSTEM);
export type UpdateAiRequestInput = z.infer<typeof updateAiRequestInput>;
export const decideAiRequestInput = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("approve"),
    version,
    comment: long.default(""),
    /** What people have to keep to. */
    conditions: long.default(""),
  }),
  z.strictObject({
    decision: z.literal("request_changes"),
    version,
    comment: written(5_000, "Say what to change first"),
  }),
  z.strictObject({ decision: z.literal("reject"), version, comment: written(5_000, "Write a reason first") }),
]);
export type DecideAiRequestInput = z.infer<typeof decideAiRequestInput>;
export const commentInput = z.strictObject({ comment: written(5_000, "Write a comment first") });
export const withdrawInput = z.strictObject({ version });

const stageFields = z.strictObject({
  name,
  description: z.string().trim().max(1_000, "Use 1,000 characters or fewer"),
  rule: z.enum(STAGE_RULES),
  /** Requests with less risk than this skip the stage. */
  lowestRisk: z.enum(RISK_LEVELS),
  /** Ids from the Members page. */
  memberIds: ids(50),
});
export const createStageInput = stageFields.partial().required({ name: true });
export type CreateStageInput = z.infer<typeof createStageInput>;
export const updateStageInput = stageFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdateStageInput = z.infer<typeof updateStageInput>;
export const STAGES_MAX = 20;
export const stageOrderInput = z.strictObject({ ids: ids(STAGES_MAX) });

/** Saves all of them at once. */
export const aiProfileInput = z.strictObject({
  riskLevel: z.enum(RISK_LEVELS).default("medium"),
  reviewDue: z.iso.date("Enter a date").nullable().default(null),
  expectedUsers: whole.default(null),
  conditions: long.default(""),
  notes: long.default(""),
});
export type AiProfileInput = z.infer<typeof aiProfileInput>;
const capabilityFields = z.strictObject({
  name: written(300, "Say what it's used for"),
  ruling: z.enum(CAPABILITY_RULINGS),
  notes: long,
});
export const createCapabilityInput = capabilityFields.partial().required({ name: true });
export type CreateCapabilityInput = z.infer<typeof createCapabilityInput>;
export const updateCapabilityInput = capabilityFields.partial().refine((v) => Object.keys(v).length > 0, NOTHING);
export type UpdateCapabilityInput = z.infer<typeof updateCapabilityInput>;
export const aiUsageInput = z.strictObject({
  day: z.iso.date("Enter a date"),
  activeUsers: whole.unwrap(),
  licensedSeats: whole.default(null),
});
export type AiUsageInput = z.infer<typeof aiUsageInput>;
export const aiRolloutInput = z.strictObject({ status: z.enum(ROLLOUT_STATUSES) });

export const SEARCH_MIN = 2;
/** `about` keeps the entries about one record. */
export const auditQuery = z.strictObject({
  before: z.coerce.number().int().positive().optional(),
  about: z.uuid().optional(),
});
/** Previews unless it's told to apply, so leaving that out can't change anything. */
export const importInput = z.strictObject({
  csv: z
    .string()
    .min(1, "The file is empty")
    .max(IMPORT_MAX_CHARS, "That file is too large. Split it into files under 2 MB."),
  apply: z.boolean().default(false),
});
export type ImportInput = z.input<typeof importInput>;
export const exportQuery = z.strictObject({ template: z.enum(["true", "false"]).default("false") });
export const searchQuery = z.strictObject({ q: z.string().trim().max(100, "Use 100 characters or fewer").default("") });

export const createInvitationInput = z.strictObject({ email, role: z.enum(ROLES) });
export type CreateInvitationInput = z.infer<typeof createInvitationInput>;
/** An image as it's written after FROM, where a star stands for any text. Without a tag it means every tag. */
export const baseImage = z
  .string()
  .trim()
  .max(150, "Use 150 characters or fewer for each image")
  .regex(
    /^[a-z0-9*][a-z0-9*._-]*(:\d+(?=\/))?(\/[a-z0-9*][a-z0-9*._-]*)*(:[\w*][\w*.-]*)?(@sha256:[a-f0-9]{64})?$/i,
    "Write each image as you would after FROM, such as node:22-*",
  );
export const MAX_BASE_IMAGES = 50;
/** How long before the date people are asked. */
export const REVIEW_NOTICE_DAYS = 14;
export type ReviewDays = Record<RiskTier, number>;
export const DEFAULT_REVIEW_DAYS: ReviewDays = { personal: 365, team: 180, "business-critical": 90 };
const reviewEvery = z.int("Use a whole number").min(30, "Use 30 days or more").max(1_095, "Use 1,095 days or fewer");
/** Who gets the apps of someone who's removed. The ones that aren't here need an owner later. */
export const removeMemberInput = z.strictObject({
  owners: z
    .array(z.strictObject({ appId: z.uuid(), ownerId: z.uuid() }))
    .max(1_000)
    .refine((list) => new Set(list.map((o) => o.appId)).size === list.length, "The same app is listed twice"),
});
export type RemoveMemberInput = z.infer<typeof removeMemberInput>;
export const updateOrganizationInput = z
  .strictObject({
    name,
    requireTwoStep: z.boolean(),
    aiReview: z.boolean(),
    aiReviewPushes: z.boolean(),
    /** Whether people may approve a release they asked for themselves. */
    selfApproval: z.boolean(),
    reviewDays: z.strictObject({ personal: reviewEvery, team: reviewEvery, "business-critical": reviewEvery }),
    /** The whole list. An empty one turns the check off. */
    baseImages: z.array(baseImage).max(MAX_BASE_IMAGES, `List ${MAX_BASE_IMAGES} images at most`),
    /** Only the ones to change. */
    modules: z.partialRecord(readyModule, z.boolean()),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to change");
export type UpdateOrganizationInput = z.infer<typeof updateOrganizationInput>;
/** The choices a new organization's admin makes once. Standards are the keys of the examples they pick. */
export const onboardingInput = z.strictObject({
  requireTwoStep: z.boolean(),
  standards: z.array(z.string().max(60)).max(50),
  modules: z.array(readyModule).max(MODULES.length).default([]),
});
export type OnboardingInput = z.input<typeof onboardingInput>;

const choice = z.strictObject({
  name,
  /** As a package list names it, so that agents add the right one. */
  package: z.string().trim().max(214).default(""),
  note: z.string().trim().max(300, "Use 300 characters or fewer").default(""),
});
const choices = z.array(choice).max(20, "Name 20 at most").default([]);
/**
 * What a standard says. The app calls these policies. Fields that came later have a default, so versions from before
 * them still open.
 */
export const standardContent = z.strictObject({
  title: name,
  /** What it's grouped under. */
  topic: z.string().trim().max(60, "Use 60 characters or fewer").default(""),
  guidance: z.string().trim().min(1, "Say what builders should do").max(4_000, "Use 4,000 characters or fewer"),
  use: choices,
  avoid: choices,
  /** Always sent to agents in full. */
  required: z.boolean().default(false),
  owner: z
    .strictObject({ kind: z.enum(["person", "team"]), id: z.uuid() })
    .nullable()
    .default(null),
  /** An empty list means any. See `standardApplies`. */
  appliesTo: z
    .strictObject({
      riskTiers: z.array(z.enum(RISK_TIERS)).max(10).default([]),
      teamIds: z.array(z.uuid()).max(50).default([]),
      builderTools: z.array(builderTool).max(50).default([]),
      data: z.array(z.enum(CLASSIFICATIONS)).max(10).default([]),
      systemIds: z.array(z.uuid()).max(50).default([]),
    })
    .prefault({}),
  /** What a scan looks for. Without any, it's guidance that Palouse doesn't check. */
  checks: z.array(standardCheck).max(10, "Add 10 checks at most").default([]),
});
export type StandardContent = z.output<typeof standardContent>;
const standardNote = z.string().trim().max(500, "Use 500 characters or fewer").default("");
export const createStandardInput = standardContent.extend({
  note: standardNote,
  /** The suggestion that this publishes, changed first or not. */
  proposalId: z.uuid().optional(),
});
export type CreateStandardInput = z.input<typeof createStandardInput>;
/** The same with everything that was left out filled in. */
export type NewStandard = z.output<typeof createStandardInput>;
/** `basedOn` is the version that was live when the edit began. */
export const publishStandardInput = createStandardInput.extend({ basedOn: z.number().int().min(1) });
export type PublishStandardInput = z.input<typeof publishStandardInput>;
export type NewStandardVersion = z.output<typeof publishStandardInput>;
/** For each person, and for everyone together. */
export const PROPOSALS_MAX = { person: 10, organization: 100 };
/** What an admin can try before publishing. */
export const previewChecksInput = standardContent.pick({ appliesTo: true, checks: true });
export type PreviewChecksInput = z.input<typeof previewChecksInput>;
export const PROPOSAL_STATES = ["waiting", "published", "declined", "withdrawn"] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];
export const proposeStandardInput = z
  .strictObject({
    /** Null for a new one. */
    standardId: z.uuid().nullable(),
    basedOn: z.number().int().min(1).nullable(),
    content: standardContent,
    reason: z.string().trim().min(1, "Say why").max(1_000, "Use 1,000 characters or fewer"),
  })
  .refine((v) => (v.standardId === null) === (v.basedOn === null), {
    path: ["basedOn"],
    error: "Say which version this is based on, and only for a policy that's there",
  });
export type ProposeStandardInput = z.input<typeof proposeStandardInput>;
export type NewProposal = z.output<typeof proposeStandardInput>;
/** An app that's here, or what's known about one that isn't yet. */
export const buildContextInput = z
  .strictObject({
    /** Its id, or its whole name. */
    app: z.string().trim().min(1).max(300).optional(),
    riskTier: z.enum(RISK_TIERS).optional(),
    /** The id or the name. */
    team: z.string().trim().min(1).max(300).optional(),
    builderTool: builderTool.optional(),
    /** By name. */
    systems: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  })
  .refine((v) => !v.app !== !v.riskTier, "Name an app, or say which risk tier it will have, and not both")
  .refine((v) => !v.app || !(v.team || v.builderTool || v.systems), "Palouse knows the rest about an app that's here");
export type BuildContextInput = z.output<typeof buildContextInput>;
export const declineProposalInput = z.strictObject({
  note: z.string().trim().min(1, "Say why, so they know what to change").max(1_000, "Use 1,000 characters or fewer"),
});
/**
 * The first part of every address in the web app that isn't an organization's, and a few kept for later. An
 * organization called "Apps" gets "apps-2", or its pages would be mistaken for these.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  ...["sign-in", "sign-up", "forgot-password", "reset-password", "invite", "welcome", "two-step", "no-organization"],
  ...[
    "apps",
    "findings",
    "scans",
    "policies",
    "release-rules",
    "design-systems",
    "systems",
    "members",
    "activity",
    "account",
    "organization",
  ],
  ...["security", "ai-policy", "api", "assets", "healthz", "mcp", "oauth", "well-known"],
  ...[
    "requests",
    "approvals",
    "services",
    "vendors",
    "use-cases",
    "artifacts",
    "incidents",
    "ai-tools",
    "people",
    "teams",
  ],
  ...["search", "import", "council", "more"],
  ...["admin", "billing", "design-systems", "docs", "help", "new", "releases", "settings", "status", "support"],
]);
/** Typing the name shows that they mean this organization. */
export const deleteOrganizationInput = z.strictObject({ name: z.string().trim().max(200) });
export const updateMemberInput = z.strictObject({ role: z.enum(ROLES) });

export const invitationTokenInput = z.strictObject({ token: z.string().min(20).max(200) });
export const PASSWORD_MIN = 12;
export const acceptInvitationInput = invitationTokenInput.extend({
  name: name.optional(),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters`).max(128).optional(),
  /** Only the first admin can send this. */
  organizationName: name.optional(),
});
/** What a self-hosted organization is called until its first admin names it. */
export const UNNAMED_ORGANIZATION = "My company";

export const signUpInput = z.strictObject({ email });
export const signUpTokenInput = z.strictObject({ token: z.string().min(20).max(1_000) });
export const completeSignUpInput = signUpTokenInput.extend({
  organizationName: name,
  name: name.optional(),
  password: acceptInvitationInput.shape.password,
});

/** What an API token can reach. Which routes each one opens is listed in apps/server/src/token-routes.ts. */
export const TOKEN_SCOPES = ["read", "write", "build-context", "results:write"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
export const TOKEN_MAX_DAYS = 365;
/** For each person in an organization. */
export const TOKENS_MAX = 20;
export const createTokenInput = z
  .strictObject({
    name,
    scope: z.enum(TOKEN_SCOPES).default("read"),
    /** The one app that it can send results for. Only for that scope, which needs it. */
    appId: z.uuid().optional(),
    expiresInDays: z
      .number()
      .int()
      .min(1, "Use at least one day")
      .max(TOKEN_MAX_DAYS, "Tokens last a year at most")
      .default(90),
  })
  .refine((v) => (v.scope === "results:write") === (v.appId !== undefined), {
    path: ["appId"],
    error: "Choose an app for a token that sends results, and only for that",
  });
export type CreateTokenInput = z.infer<typeof createTokenInput>;

/** What a connected agent can do. Write includes read. */
export const AGENT_ACCESS = ["read", "write"] as const;
export type AgentAccess = (typeof AGENT_ACCESS)[number];
/** For each person in an organization. */
export const AGENTS_MAX = 50;
/** The page's own address, signed by the server, says which agent is asking and for what. */
const agentQuery = z.string().min(1).max(8_000);
export const agentAskingInput = z.strictObject({ query: agentQuery });
export const answerAgentInput = z.discriminatedUnion("allow", [
  z.strictObject({ allow: z.literal(false), query: agentQuery }),
  z.strictObject({
    allow: z.literal(true),
    query: agentQuery,
    organizationId: z.uuid(),
    access: z.enum(AGENT_ACCESS).default("read"),
  }),
]);
export type AnswerAgentInput = z.input<typeof answerAgentInput>;

// The admin portal, for the people at Studio Palouse who run the hosted version.
/** Kept in our own log, not shown to the customer. */
const reason = z.string().trim().min(1, "Say why").max(500, "Use 500 characters or fewer");
export const customerChange = z.strictObject({
  change: z.enum(["suspend", "resume", "restore", "release_domain"]),
  reason,
});
export type CustomerChange = z.infer<typeof customerChange>;
export const memberChange = z.strictObject({ change: z.enum(["reset_two_step", "sign_out"]), reason });
export type MemberChange = z.infer<typeof memberChange>;
export const customersQuery = z.strictObject({ q: z.string().trim().max(200).default("") });
export const addStaffInput = z.strictObject({ name, email });
export type AddStaffInput = z.infer<typeof addStaffInput>;

export const findingsQuery = z.strictObject({
  appId: z.uuid().optional(),
  state: z.enum(["open", "ruled_out", "waived", "false_positive", "resolved", "cleared"]).default("open"),
});

export const packagesQuery = z.strictObject({
  name: z.string().trim().min(2, "Type at least 2 letters of the name").max(200),
  version: z.string().trim().max(100).optional(),
});

export const fixPromptQuery = z.strictObject({ findingId: z.uuid().optional() });
/** Without ids, all of them. */
export const readNotificationsInput = z.strictObject({ ids: z.array(z.uuid()).max(100).optional() });

// What the API returns. Dates are ISO strings.
export type PersonRef = { id: string; name: string };
/** A host that an app calls, and that Palouse has no name for. */
export type SeenHost = { host: string; places: string[] };
export type AppReview = {
  dueAt: string;
  /** When someone last said so. */
  confirmedAt: string | null;
  /** Soon is when Palouse starts to ask, and late is once the date has passed. */
  state: "later" | "soon" | "late";
  /** Whether this person is one who can answer: the owner, or an admin. */
  canConfirm: boolean;
};
export type App = {
  id: string;
  slug: string;
  name: string;
  description: string;
  owner: PersonRef | null;
  /** An admin removed the owner from the organization. Someone who never had a login hasn't left. */
  ownerLeft: boolean;
  /** When someone has to say that it's still needed. Null when it's retired, and for people who can't edit the app. */
  review: AppReview | null;
  team: PersonRef | null;
  builderTool: BuilderTool;
  sourceKind: SourceKind;
  deployedUrl: string | null;
  deployedAt: string | null;
  riskTier: RiskTier;
  status: AppStatus;
  systems: (PersonRef & {
    classification: Classification;
    evidence: string[];
    /** It was found in the code once, and the last scan didn't see it. A person decides whether to take it off. */
    missing: boolean;
    /** Null when it doesn't need approval, and for people who can't edit the app. */
    approval: SystemNeed | null;
  })[];
  /** What the last scan saw in the code and nobody has confirmed. Null for people who can't edit the app. */
  seen: {
    systems: { key: string; name: string; evidence: string[]; approval: SystemNeed | null }[];
    hosts: SeenHost[];
  } | null;
  source: AppSource | null;
  canEdit: boolean;
  /** The request it came from, for people who can open that. */
  requestId: string | null;
  /** Only for people who can edit the app, because it says what's wrong with it. */
  lastScan: ScanSummary | null;
  /** The last check of its live address. It never counts as a scan, but the release rules count what it found. */
  lastCheck: ScanSummary | null;
  /** Open findings from its live address, when that address was removed. Nothing can check them again. */
  leftFindings: { count: number; keys: number } | null;
  /** The customer's own scanners that sent results. Null for people who can't edit the app. */
  outsideScanners: OutsideScanner[] | null;
  openFindings: SeverityCounts | null;
  openReach: ReachCounts | null;
  /** What the release rules say. */
  release: Release | null;
  /** Someone asked to release the newest code, and maybe got a yes. */
  approval: ApprovalRef | null;
  createdAt: string;
  updatedAt: string;
};
/** Waiting is for a reviewer or an admin. Asked is for the person who sent it. */
export type AppRequestStatus = "waiting" | "asked" | "accepted" | "declined";
export type AppRequest = {
  id: string;
  name: string;
  purpose: string;
  audience: string;
  owner: PersonRef | null;
  systems: AppSystemInput[];
  ticketUrl: string | null;
  status: AppRequestStatus;
  /** Set when it's accepted. */
  riskTier: RiskTier | null;
  requestedBy: string;
  isYours: boolean;
  /** The app that was added for it. */
  app: PersonRef | null;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type AppRequestEvent = {
  id: string;
  type: "requested" | "changed" | "asked" | "answered" | "accepted" | "declined" | "added";
  by: string;
  note: string;
  riskTier: RiskTier | null;
  /** They decided on their own request. */
  own: boolean;
  at: string;
};
export type AppRequestDetail = AppRequest & { events: AppRequestEvent[] };
/** Ordered from most to least severe. */
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export type SeverityCounts = Record<Severity, number>;
export type ScanCounts = SeverityCounts & { opened: number; resolved: number };
export type FindingCategory = "secrets" | "dependencies" | "code" | "config" | "standards";
/**
 * Whether a problem can affect the app that people use: "live" when it may, "dev" when only building and
 * testing touch it, null when Palouse can't tell. It never changes the severity, and null is treated as live.
 */
export type Reach = "live" | "dev" | null;
export type ReachCounts = { live: number; dev: number; unknown: number };
export type Confidence = "high" | "medium" | "low";
/** The scanners, by the names they go by. */
export const TOOL_LABEL: Record<string, string> = {
  gitleaks: "Gitleaks",
  opengrep: "Opengrep",
  trivy: "Trivy",
  "osv-scanner": "OSV-Scanner",
  palouse: "Palouse checks",
  review: "AI review",
  "live-page": "Page and headers",
  "live-scripts": "Scripts on the page",
};
export function toolLabel(tool: string) {
  const outside = outsideName(tool);
  return outside ? outsideLabel(outside) : (TOOL_LABEL[tool] ?? tool);
}
export type ScanStatus = "queued" | "running" | "done" | "failed";
/** In the order they happen. "updating" downloads the lists of known flaws, about once a day. "reviewing" is optional. */
/** What started a scan. `schedule` is each night for code, and each week for a live address. */
export const SCAN_TRIGGERS = ["manual", "pull_request", "push", "schedule", "outside"] as const;
export type ScanTrigger = (typeof SCAN_TRIGGERS)[number];
export const SCAN_STEPS = ["preparing", "updating", "reading", "checking", "reviewing", "saving"] as const;
export type ScanStep = (typeof SCAN_STEPS)[number];
/** A scan reads the code. A check of the address only sees what any visitor gets. */
/** `pull` is the code of a pull request. What it finds stays with that scan and never changes the app. */
/** `outside` came from a scanner that the customer runs. It can be about a pull request too. */
export type ScanKind = "code" | "url" | "pull" | "outside";
export type ScanSummary = {
  id: string;
  kind: ScanKind;
  /** The address that was checked. Null for a scan of the code. */
  url: string | null;
  /** Whether Palouse started it by itself on a schedule: each night for code, each week for an address. */
  scheduled: boolean;
  trigger: ScanTrigger;
  /** Which of the customer's own scanners sent it. */
  outside: string | null;
  /** The number of the pull request that was scanned. */
  pull: number | null;
  status: ScanStatus;
  /** What a running scan is doing. */
  step: ScanStep | null;
  /** Missing when the account is gone. */
  requestedBy: string | null;
  /** Null when the code was uploaded. */
  branch: string | null;
  commit: string | null;
  /** SHA-256 of the zip that was uploaded. Null when the code came from a repo. */
  uploadHash: string | null;
  error: string | null;
  /** What wasn't checked, and why. */
  notes: string[];
  counts: ScanCounts | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
/** A problem that a pull request adds. It isn't one of the app's findings, because it isn't merged. */
export type AddedFinding = Pick<
  Finding,
  "category" | "severity" | "confidence" | "reach" | "title" | "path" | "line"
> & {
  message: string;
  snippet: { startLine: number; text: string } | null;
  link: string | null;
  standard: StandardRef | null;
};
export type Scan = ScanSummary & {
  app: PersonRef;
  /** Null when the code was uploaded, and for a check of an address. */
  repo: { fullName: string; url: string; folder: string } | null;
  /** What a pull request adds to the app, and what the release rules say about that. Null for any other scan. */
  adds: { findings: AddedFinding[]; more: boolean; release: Release | null; approval: ApprovalRef | null } | null;
  /** What the customer's own scanners last sent about the same pull request. */
  outsideResults: ScanSummary[];
  files: number | null;
  /** Null when the AI review is off or didn't finish. */
  review: ScanReview | null;
  vulnerabilityDataAt: string | null;
  runs: { tool: string; version: string; ok: boolean; ms: number; error: string | null }[];
};
export type Package = {
  name: string;
  version: string;
  /** What the advisory says, such as "8.1.7, 7.3.8". packageAdvice picks the one that fits. */
  fixedIn: string | null;
  ids: string[];
  /** The app's own packages that bring it in. Empty when the app asks for it directly, null when that isn't known. */
  via: string[] | null;
};
/** Why a file's packages aren't in an app's list. */
export const PACKAGE_GAPS = ["unread", "unpinned", "no_lockfile"] as const;
export type PackageGap = (typeof PACKAGE_GAPS)[number];
export const GAP_LABEL: Record<PackageGap, string> = {
  unread: "couldn't be read",
  unpinned: "has packages without an exact version",
  no_lockfile: "has no lockfile",
};
export type ListedPackage = {
  /** The type in a package URL, such as "npm" or "pypi". */
  ecosystem: string;
  name: string;
  version: string;
  path: string;
  /** Whether the app asks for it itself. Null when the file doesn't say. */
  direct: boolean | null;
  /** Only needed to build or test. */
  dev: boolean;
};
export type AppPackages = {
  listedAt: string;
  /** False when a later scan ended without a list, so this is the last good one. */
  isLatest: boolean;
  total: number;
  dev: number;
  missing: { path: string; why: PackageGap }[];
  /** There were more than we keep. */
  cut: boolean;
};
/** An app that a search can't fully answer for: no list yet, one from an older scan, or one with gaps. */
export type UncheckedApp = { id: string; name: string; why: "none" | "old" | "partial"; listedAt: string | null };
export type PackageSearch = {
  /** `unsure` when its version can't be compared with the ones that were asked for. */
  results: (ListedPackage & { app: { id: string; name: string }; unsure: boolean })[];
  more: boolean;
  unchecked: UncheckedApp[];
};
/** When to fix it, for this app. The severity stays what the rule or the advisory says. */
export const PRIORITIES = ["now", "soon", "routine"] as const;
export type Priority = (typeof PRIORITIES)[number];
export type Place = { path: string; line: number };
/**
 * What the AI review says about one finding. Palouse never runs the code, so nothing here is "confirmed":
 * "likely" has a path through the code behind it, and "unverified" doesn't.
 */
export type FindingReview = {
  priority: Priority;
  priorityReason: string;
  /** Null for packages. The advisory says that the flaw is real, not that this app is open to it. */
  status: "likely" | "unverified" | null;
  /** Who could use it, what they need first, and what they'd get. */
  who: string | null;
  needs: string | null;
  gets: string | null;
  /** From what someone outside controls to where it does harm. */
  trace: (Place & { note: string })[];
  fix: string | null;
  /** A test that fails before the fix and passes after it. */
  test: string | null;
  /** For packages. Null means that it isn't known. */
  usage: { imported: boolean | null; used: boolean | null } | null;
  /** Why it isn't a problem here, with the code that shows it. */
  ruledOut: (Place & { reason: string }) | null;
};
/** What the AI review says about the whole app. */
export type ScanReview = {
  model: string;
  profile: {
    exposure: "public" | "internal" | "unknown";
    signIn: string | null;
    secrets: string[];
    canChange: string[];
    hosting: string | null;
  };
  /** Where input from outside comes in, and where it goes. */
  inputs: (Place & { from: string; to: string })[];
  ruledOut: (Place & { title: string; reason: string })[];
  /** Not security, such as a missing health check. */
  advice: { title: string; detail: string }[];
  /** Risks that the repo's own documents mention. */
  knownRisks: { path: string; detail: string }[];
  checks: RepoCheck[];
  filesRead: number;
  filesLeft: number;
  notCovered: string[];
  tokens: { input: number; output: number };
};
/** Something outside the code, such as branch protection. */
export type RepoCheck = { name: string; result: "on" | "off" | "not_checked"; detail: string };
export type Finding = {
  id: string;
  app: PersonRef;
  /** The customer\'s own scanner that reported it. Null when Palouse found it. */
  outside: string | null;
  category: FindingCategory;
  severity: Severity;
  confidence: Confidence;
  reach: Reach;
  title: string;
  path: string;
  line: number | null;
  package: Package | null;
  /** Null when no AI review covered it. */
  priority: Priority | null;
  state: FindingState;
  /** The AI review ruled it out and no reviewer has said whether that's right. It still counts until then. */
  undecided: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
};
/**
 * Cleared means that a person put it away because it can't be checked anymore, or that it was a guess from the code
 * about headers and the live address has the answer now. Nobody knows if it was fixed.
 */
/** `waived` and `false_positive` are what a reviewer said, for as long as that stands. The code still has the problem. */
export type FindingState = "open" | "ruled_out" | "waived" | "false_positive" | "resolved" | "cleared";
export type FindingEventType =
  | "opened"
  | "resolved"
  | "reopened"
  | "ruled_out"
  | "cleared"
  /** The policy it broke was changed or removed, or isn't for this app anymore. Nobody knows if the code changed. */
  | "policy_changed"
  | RuledOutDecision;
export type FindingDetail = Finding & {
  /** The policy it breaks, as it was when the scan ran. `live` is null when that was deleted. */
  standard: (StandardRef & { title: string; live: number | null }) | null;
  review: FindingReview | null;
  /** What a reviewer said about the AI review ruling it out. Null when nobody has, or when there's nothing to answer. */
  decision: { answer: RuledOutDecision; by: string; at: string } | null;
  /** Whether this person may answer that now. */
  canDecide: boolean;
  /** Every request to accept it, or to say that it's not a problem, newest first. */
  waivers: Waiver[];
  canAsk: boolean;
  /** In days, from the release rules. */
  longestWaiver: number;
  ruleId: string;
  message: string;
  snippet: { startLine: number; text: string } | null;
  link: string | null;
  tools: string[];
  /** Opens the line on GitHub, at the commit that was scanned, or the page or script on the live site. */
  sourceUrl: string | null;
  events: { type: FindingEventType; at: string; scanId: string; commit: string | null }[];
};
/** Text to paste into a coding agent. */
export type FixPrompt = { text: string; findings: number; more: boolean };
export type Notification = {
  id: string;
  type:
    | "scan_done"
    | "scan_failed"
    | "app_assigned"
    | "app_review_soon"
    | "app_review_due"
    | "app_review_late"
    | "apps_need_owner"
    | "member_joined"
    | "role_changed"
    | "join_requested"
    | "request_received"
    | "request_answered"
    | "request_asked"
    | "request_accepted"
    | "request_declined"
    | "submission_received"
    | "submission_approved"
    | "submission_declined"
    | "ai_request_received"
    | "ai_request_comment"
    | "ai_request_changes"
    | "ai_request_approved"
    | "ai_request_rejected"
    | "connection_removed"
    | "release_requested"
    | "release_approved"
    | "release_declined"
    | "waiver_requested"
    | "waiver_approved"
    | "waiver_declined"
    | "system_approval_needed"
    | "system_approval_requested"
    | "system_approval_approved"
    | "system_approval_declined"
    | "system_approval_withdrawn"
    | "standard_proposed"
    | "standard_published"
    | "standard_declined";
  app: PersonRef | null;
  request: PersonRef | null;
  useCase: PersonRef | null;
  artifact: PersonRef | null;
  aiRequest: PersonRef | null;
  approvalId: string | null;
  findingId: string | null;
  systemApprovalId: string | null;
  standardProposalId: string | null;
  scanId: string | null;
  scanKind: ScanKind | null;
  /** For a finished scan. */
  counts: ScanCounts | null;
  /**
   * Who joined or asked to, the new role, the GitHub account, the system that needs approval, the policy, why admins are
   * asked about an app, or how many apps need an owner.
   */
  detail: string | null;
  read: boolean;
  createdAt: string;
};
export type Notifications = {
  notifications: Notification[];
  unread: number;
  /** One of their scans is running, so there will be news soon. */
  waiting: boolean;
};
export type Found<T> = { value: T; evidence: string[] };
/** What a repository's files say about the app. Suggestions until a person confirms them. */
export type Detected = {
  name: string;
  description: string;
  builder: Found<BuilderTool>;
  deployedUrl: Found<string> | null;
  systems: { name: string; evidence: string[] }[];
};
export type RepoRef = {
  fullName: string;
  url: string;
  private: boolean;
  branch: string;
  folder: string;
  commit: string;
};
/** builderEvidence is empty when a person chose something other than what was found. */
export type AppSource = RepoRef & {
  readAt: string;
  builderEvidence: string[];
  /** "gone" when GitHub doesn't show Palouse the repo anymore, "private" when it was public and has to be linked again. */
  problem: "gone" | "private" | null;
  /** The release rules on GitHub. Null until Palouse tried to show them there. */
  check: {
    name: string;
    state: "shown" | "not_allowed" | "no_access";
    /** Whether GitHub waits for it before a merge. Null when Palouse can't tell. */
    required: boolean | null;
  } | null;
};
export type Inspection = {
  id: string;
  repo: RepoRef;
  detected: Detected;
  /** Whoever made most of the recent commits. The id is set when they're already in Palouse. */
  suggestedOwner: { id: string | null; name: string; commits: number; of: number } | null;
  /** An app already registered from the same place. */
  existing: PersonRef | null;
};
export type System = PersonRef & {
  /** Whether you can rename it. */
  canRename: boolean;
  /** Null when the Systems module is off. */
  details: SystemDetails | null;
  /** Whether each app that uses it needs a yes from a reviewer, and what to say when asking. */
  approval: { needed: boolean; note: string };
  apps: (PersonRef & { classification: Classification; riskTier: RiskTier; detected: boolean })[];
};
export type SystemDetails = Omit<SystemDetailsInput, "supportTeamId" | "cost" | "seats" | "contractUrl"> & {
  /** Null when this person can't see it. Only admins, reviewers and its owners can. */
  contract: (Pick<SystemDetailsInput, "cost" | "seats"> & { url: string | null }) | null;
  /** Null when Vendors is off, because there's no page to open then. */
  vendorId: string | null;
  supportTeam: PersonRef | null;
  /** The id is of the entry in this list. One person can be here twice, as different kinds of owner. */
  owners: { id: string; personId: string; name: string; kind: OwnerKind; canSignIn: boolean }[];
  /** The problem that's open now, or null when it's working. */
  problem: SystemUpdate | null;
  /** When a logo was uploaded, or null if there isn't one. */
  logoAt: string | null;
  /** Admins, and people named as its owners. */
  canEdit: boolean;
};
export type SystemUpdate = { id: string; status: SystemStatus; message: string; author: string; createdAt: string };
export type SystemPage = Omit<System, "details"> & {
  details: SystemDetails;
  updates: SystemUpdate[];
  /** Its own status page, or its vendor's. */
  statusPage: { url: string; vendors: boolean } | null;
  vendor: (PersonRef & Pick<Vendor, "website" | "contactName" | "contactEmail" | "contactPhone">) | null;
  /** These three are null when their module is off. */
  useCases: UseCaseRef[] | null;
  artifacts: ArtifactRef[] | null;
  incidents: (IncidentRef & { impact: IncidentImpactLevel; vendorResponse: string })[] | null;
  canDelete: boolean;
};
/** Something that anyone can send in, and that a system's owner or an admin reviews. */
type Reviewed = {
  review: ReviewStatus;
  /** Why it was declined. */
  reviewNote: string | null;
  submittedBy: string;
  isYours: boolean;
  /** Changing and deleting go together. */
  canEdit: boolean;
  canReview: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
};
export type UseCaseRef = PersonRef & { status: UseCaseStatus; review: ReviewStatus };
export type ArtifactRef = PersonRef & { type: ArtifactType; status: ArtifactStatus; review: ReviewStatus };
export type IncidentRef = PersonRef & {
  severity: Severity;
  status: IncidentStatus;
  occurredOn: string | null;
};
export type SystemRef = PersonRef & { kind: SystemKind };
export type UseCase = Reviewed & {
  id: string;
  title: string;
  description: string;
  businessValue: string;
  status: UseCaseStatus;
  team: PersonRef | null;
  systems: SystemRef[];
  artifacts: ArtifactRef[];
};
export type Artifact = Reviewed & {
  id: string;
  name: string;
  type: ArtifactType;
  description: string;
  url: string | null;
  externalId: string | null;
  environment: string | null;
  status: ArtifactStatus;
  system: SystemRef;
  owner: PersonRef | null;
  /** The app it was registered as. */
  app: PersonRef | null;
  useCases: UseCaseRef[];
};
/** Something that waits for this person's review. */
export type Submission = PersonRef & { type: "use_case" | "artifact"; submittedBy: string; updatedAt: string };
export type Incident = {
  id: string;
  title: string;
  description: string;
  severity: Severity;
  status: IncidentStatus;
  occurredOn: string | null;
  vendor: PersonRef | null;
  sourceUrl: string | null;
  references: string | null;
  resolvedAt: string | null;
  createdAt: string;
  systems: number;
  affected: number;
  unknown: number;
  canEdit: boolean;
};
export type IncidentPage = Incident & {
  vendorPages: Pick<Vendor, "statusPageUrl" | "securityUrl"> | null;
  impacts: {
    system: SystemRef & { criticality: SystemDetails["criticality"] };
    impact: IncidentImpactLevel;
    vendorResponse: string;
    notes: string;
    updatedAt: string;
    canEdit: boolean;
  }[];
};
export type AiRequest = {
  id: string;
  title: string;
  vendor: string | null;
  kind: AiRequestKind;
  system: PersonRef | null;
  team: PersonRef | null;
  capability: string;
  riskLevel: RiskLevel;
  status: AiRequestStatus;
  /** The stage that's deciding now. */
  stage: string | null;
  requestedBy: string;
  isYours: boolean;
  /** This person can decide now, or it's theirs and needs changes. */
  waitsForYou: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
};
export type AiRequestDetail = AiRequest & {
  url: string | null;
  businessCase: string;
  dataDescription: string;
  expectedUsers: number | null;
  estimatedCost: string | null;
  answers: RiskAnswers;
  /** Why it has its risk level. */
  reasons: string[];
  conditions: string;
  /** The tool it became, once it's approved. */
  result: PersonRef | null;
  steps: {
    id: string;
    name: string;
    rule: StageRule;
    status: AiStepStatus;
    /** Who can decide. Empty once it's done. */
    reviewers: string[];
    approvedBy: string[];
  }[];
  events: {
    id: string;
    type: AiEventType;
    stage: string | null;
    by: string;
    comment: string;
    conditions: string;
    /** They decided on their own request. */
    own: boolean;
    at: string;
  }[];
  canDecide: boolean;
  /** They approved this stage, and it waits for the others. */
  youApproved: boolean;
  canEdit: boolean;
  canWithdraw: boolean;
};
export type CouncilStage = {
  id: string;
  name: string;
  description: string;
  rule: StageRule;
  lowestRisk: RiskLevel;
  /** The ids are of memberships. */
  members: PersonRef[];
};
export type AiProfile = {
  riskLevel: RiskLevel;
  approvedAt: string | null;
  reviewDue: string | null;
  expectedUsers: number | null;
  conditions: string;
  notes: string;
};
export type AiUsage = { id: string; day: string; activeUsers: number; licensedSeats: number | null };
export type AiTool = PersonRef & {
  vendorName: string | null;
  lifecycle: SystemDetails["lifecycle"];
  riskLevel: RiskLevel;
  approvedAt: string | null;
  reviewDue: string | null;
  overdue: boolean;
  capabilities: Record<CapabilityRuling, number>;
  usage: Omit<AiUsage, "id"> | null;
  /** From 0 to 1. Null when there's nothing to compare with. */
  adoption: number | null;
  teams: { adopted: number; piloting: number };
};
export type AiTools = {
  tools: AiTool[];
  summary: {
    /** Approved or restricted. */
    capabilities: number;
    openRequests: number;
    /** On average. Null until one is decided. */
    daysToDecide: number | null;
    adoption: number | null;
    overdue: number;
  };
};
/** What AI governance keeps about one system. */
export type AiDetails = {
  canEdit: boolean;
  /** Null when it isn't on the list of AI tools. The rest is empty then. */
  profile: AiProfile | null;
  capabilities: (PersonRef & { ruling: CapabilityRuling; notes: string; requestId: string | null })[];
  /** Newest first. */
  usage: AiUsage[];
  adoption: number | null;
  /** Every team, whether or not it has started. */
  rollouts: { team: PersonRef; status: RolloutStatus; adoptedAt: string | null }[];
  requests: AiRequest[];
};
export type NewSystems = { created: PersonRef[]; skipped: string[] };
export type Vendor = PersonRef & {
  website: string | null;
  statusPageUrl: string | null;
  securityUrl: string | null;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  notes: string;
  systems: number;
};
export type VendorPage = Omit<Vendor, "systems"> & {
  systems: (PersonRef & { kind: SystemKind; lifecycle: SystemDetails["lifecycle"]; problem: SystemUpdate | null })[];
  /** Null when that module is off. */
  incidents: IncidentRef[] | null;
};
export type StarterCatalog = {
  categories: string[];
  systems: { name: string; vendor: string; category: string; url: string; listed: boolean }[];
  /** Yours first, then well-known ones. */
  vendors: { name: string; yours: boolean; systems: number }[];
};
/** Microsoft Entra ID, to find the apps that people sign in to. */
export type Integrations = {
  entra: {
    /** Whether whoever runs this Palouse has set it up. */
    available: boolean;
    connection: { tenantId: string; connectedAt: string; lastCheckedAt: string | null } | null;
  };
};
export type FoundApp = {
  id: string;
  /** What it's called in Entra. */
  appName: string;
  /** What it would be added as. The rest comes from the starter catalog when it's in there. */
  name: string;
  vendorName: string | null;
  category: string | null;
  url: string | null;
  known: boolean;
  /** Already one of the organization's systems. */
  listed: boolean;
};
/** What a new organization still has to do. Worked out from what's there, so it's right however it got done. */
export type GettingStarted = {
  /** False once it's all done, or an admin dismissed it. */
  show: boolean;
  steps: { systems: boolean; owners: boolean; team: boolean };
  withoutOwner: number;
};
export type Connection = {
  id: string;
  account: string;
  settingsUrl: string;
  createdAt: string;
  /** When GitHub stopped letting Palouse in. Null while it works. */
  removedAt: string | null;
  /** What GitHub's owner still has to approve, such as "checks". */
  missingPermissions: string[];
};
export type Connections = { available: boolean; connections: Connection[] };
export type Repository = {
  id: string;
  fullName: string;
  description: string | null;
  private: boolean;
  archived: boolean;
};
/** Only admins are told who has been invited. To everyone else that's "none". */
/** "left" is for someone an admin removed. */
export type PersonAccess = "member" | "invited" | "left" | "none";
export type Person = PersonRef & {
  email: string | null;
  title: string | null;
  team: PersonRef | null;
  access: PersonAccess;
};
export type PersonDetail = Person & {
  systems: (PersonRef & { kind: OwnerKind; systemKind: SystemKind })[];
  apps: PersonRef[];
  /** Null when that module is off. */
  artifacts: ArtifactRef[] | null;
};
export type Team = PersonRef & { description: string; people: number; apps: number };
export type TeamDetail = PersonRef & {
  description: string;
  people: Person[];
  apps: PersonRef[];
  /** Null when that module is off. */
  useCases: UseCaseRef[] | null;
};
export type Renewal = PersonRef & {
  kind: SystemKind;
  renewalDate: string;
  noticeDays: number | null;
  /** Null when it has none, or when Vendors is off. */
  vendor: (PersonRef & Pick<Vendor, "contactName" | "contactEmail" | "contactPhone">) | null;
};
/** What someone sees first when a module is on. */
export type Overview = {
  counts: {
    apps: number;
    findings: number;
    /** This and the ones below are null when that module is off. */
    systems: number | null;
    services: number | null;
    vendors: number | null;
    useCases: number | null;
    artifacts: number | null;
    aiTools: number | null;
    people: number;
    teams: number;
  };
  /** Systems that aren't working as they should. */
  problems: (PersonRef & { kind: SystemKind; problem: SystemUpdate })[];
  /** Requests for an app that need this person's answer. */
  waiting: PersonRef[];
  /** Use cases and artifacts that this person can approve. */
  submissions: Submission[];
  /** AI tool requests that wait for this person. */
  aiRequests: PersonRef[];
  /** Incidents that aren't resolved. Null when that module is off. */
  incidents: IncidentRef[] | null;
  /** What renews in the next 90 days and what's overdue, soonest first. Says nothing about cost. */
  renewals: { total: number; first: Renewal[] };
  appsWithoutOwner: { total: number; first: PersonRef[] };
  systemsWithoutOwner: { total: number; first: (PersonRef & { kind: SystemKind })[] };
  artifactsWithoutOwner: { total: number; first: PersonRef[] };
  /** Null for people who can't read the activity log. */
  activity: AuditEvent[] | null;
};
export type SearchHit = {
  type:
    | "app"
    | "finding"
    | "request"
    | "system"
    | "service"
    | "vendor"
    | "use_case"
    | "artifact"
    | "incident"
    | "ai_request"
    | "person"
    | "team";
  id: string;
  name: string;
  /** A line to tell it apart. */
  detail: string;
};
export type Member = {
  id: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
  isYou: boolean;
  twoStep: boolean;
};
/** An app that someone owns, for when an admin removes them. */
export type MemberApp = PersonRef & { riskTier: RiskTier };
/** Requested means that they asked to join and an admin hasn't answered yet. */
export type Invitation = { id: string; email: string; role: Role; requested: boolean; expiresAt: string };
export type Organization = {
  id: string;
  name: string;
  slug: string;
  role: Role;
  /** Whether everyone needs two-step sign-in, and not only admins and reviewers. */
  requireTwoStep: boolean;
  /** Whether this person is in a stage of the AI council, while AI governance is on. */
  onCouncil: boolean;
  /** Whether scans may send code to Anthropic for the AI review. */
  aiReview: boolean;
  /** Whether it also reads each push. Otherwise only scans that a person starts. */
  aiReviewPushes: boolean;
  selfApproval: boolean;
  reviewDays: ReviewDays;
  /** Base images that apps may be built on. Empty means that nobody checks. */
  baseImages: string[];
  /** The ones an admin chose. Use moduleOn to ask whether one is on. */
  modules: Module[];
  /** False until an admin has gone through the first choices. */
  onboarded: boolean;
};
export type ApiToken = {
  id: string;
  name: string;
  scope: TokenScope;
  /** The only app it's for. Null when it isn't limited to one. */
  app: PersonRef | null;
  /** The last characters, to tell tokens apart. */
  ending: string;
  owner: string;
  isYours: boolean;
  createdAt: string;
  expiresAt: string;
  /** Right to about ten minutes. */
  lastUsedAt: string | null;
};
/** An assistant or a coding agent that someone connected by signing in. */
export type ConnectedAgent = {
  id: string;
  name: string;
  /** The website that vouches for the name. Null when it only named itself. */
  website: string | null;
  access: AgentAccess;
  owner: string;
  isYours: boolean;
  connectedAt: string;
  /** Right to about ten minutes. */
  lastUsedAt: string | null;
};
/** An agent that's asking to be connected. */
export type AgentAsking = {
  name: string;
  website: string | null;
  /** Where the browser goes next. Null when that's an app on the person's own computer. */
  returnsTo: string | null;
  /** Whether it asked to change things too, and not only to read. */
  asksToWrite: boolean;
};
/** The only time the token itself is sent. */
export type NewApiToken = ApiToken & { token: string };
/** What someone who proved that they own a work address can do next. */
export type SignUpPreview = {
  email: string;
  hasAccount: boolean;
  /** Set when their company is already on Palouse. */
  organizationName: string | null;
};
/** How apps get built here, for people and their coding agents. Shown as policies. */
/** What it names by id: teams, systems and its owner. One that's missing was deleted. */
type Names = { names: Record<string, string> };
export type Standard = StandardContent & Names & { id: string; version: number; updatedAt: string };
export type StandardVersion = StandardContent &
  Names & { version: number; note: string; publishedBy: string | null; publishedAt: string };
export type StandardVersionRef = Pick<StandardVersion, "version" | "title" | "note" | "publishedBy" | "publishedAt">;
/** Newest version first. */
export type StandardPage = Standard & {
  versions: StandardVersionRef[];
  /** For admins, when the required ones are too long for an agent. */
  warning: string | null;
};
export type StandardProposal = {
  id: string;
  /** The title is what it's called now, or what was suggested for a new one. */
  standard: { id: string | null; title: string };
  state: ProposalState;
  reason: string;
  /** Who sent it, or whose agent did. */
  proposedBy: string;
  /** The agent's name, when it was one. */
  agent: string | null;
  isYours: boolean;
  basedOn: number | null;
  createdAt: string;
  decision: { by: string; note: string; at: string } | null;
};
export type StandardProposalDetail = StandardProposal &
  Names & {
    suggested: StandardContent;
    /** The version it was written from. Null for a new one. */
    base: StandardContent | null;
    /** Null for a new one, and when the policy was deleted. */
    live: { version: number; content: StandardContent } | null;
    /** What to publish so that nothing else is undone. */
    merged: StandardContent;
    /** What others changed since. */
    since: (keyof StandardContent)[];
    /** Parts that both changed. */
    conflicts: (keyof StandardContent)[];
  };
/** Admins, reviewers and the AI council always need two-step sign-in. Members need it when their organization says so. */
export const needsTwoStep = (org: Pick<Organization, "role" | "requireTwoStep" | "onCouncil">) =>
  org.requireTwoStep || org.role !== "member" || org.onCouncil;
/** How long someone who needs two-step sign-in can put it off, once. */
export const TWO_STEP_SKIP_DAYS = 7;
/** Deleted organizations are kept this long, in case it was a mistake. The erase function in the database uses it too. */
export const KEEP_DELETED_MONTHS = 6;
export type Me = {
  user: {
    id: string;
    name: string;
    email: string;
    twoStep: boolean;
    /** When they can no longer go without it. Empty if they never put it off. */
    twoStepSkipUntil: string | null;
  };
  organizations: Organization[];
  /** Names of organizations they're in that Studio Palouse has closed for now. */
  suspended: string[];
  /** Whether whoever runs this Palouse has set the AI review up. */
  aiReviewAvailable: boolean;
  /** Whether agents can connect by signing in, which needs https. With an API token they always can. */
  agentsCanSignIn: boolean;
};
/** Whether two-step sign-in has to be set up before this person can go on. */
export const mustSetUpTwoStep = (org: Pick<Organization, "role" | "requireTwoStep" | "onCouncil">, user: Me["user"]) =>
  needsTwoStep(org) && !user.twoStep && !(user.twoStepSkipUntil && new Date(user.twoStepSkipUntil) > new Date());
export type AuditEvent = {
  id: string;
  seq: number;
  at: string;
  actorName: string;
  /** Missing when their account is gone. */
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string;
  entityName: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};
export type AuditCheck = { ok: true; count: number } | { ok: false; brokenAt: number };

export type Customer = {
  id: string;
  name: string;
  /** Whoever has an address there can ask to join. Empty when nobody signed up with a work email. */
  domain: string | null;
  state: "active" | "suspended" | "deleted";
  createdAt: string;
  people: number;
  apps: number;
  /** In the last 30 days. */
  scans: number;
  failedScans: number;
  /** By any of its people. Someone in two organizations counts for both. */
  lastSignInAt: string | null;
};
export type CustomerList = {
  /** The newest ones that match. `matching` says how many there are in all. */
  customers: Customer[];
  matching: number;
  totals: {
    active: number;
    suspended: number;
    /** Signed up in the last 30 days. */
    recent: number;
    people: number;
    /** In the last 7 days. */
    scans: number;
    failedScans: number;
    waiting: number;
    waitingSince: string | null;
  };
};
/** Background jobs, without what they're about or what went wrong. */
export type StaffJobs = {
  failed: {
    id: string;
    type: string;
    /** Null for work that belongs to Palouse itself. */
    organization: { id: string; name: string } | null;
    attempts: number;
    failedAt: string;
  }[];
  /** Due over an hour ago and still not started, so the server may not be waking up. */
  late: number;
};
export type CustomerDetail = Customer & {
  slug: string;
  requireTwoStep: boolean;
  onboarded: boolean;
  suspendedAt: string | null;
  deletedAt: string | null;
  erasedOn: string | null;
  members: {
    id: string;
    name: string;
    email: string;
    role: Role;
    twoStep: boolean;
    joinedAt: string;
    lastSignInAt: string | null;
  }[];
  recentScans: {
    id: string;
    status: ScanStatus;
    error: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  }[];
  actions: StaffAction[];
};
export type StaffAction = {
  id: string;
  at: string;
  staffName: string;
  action: string;
  organizationId: string | null;
  target: string;
  reason: string;
};
export type StaffMember = { id: string; name: string; email: string; twoStep: boolean; isYou: boolean };

/** What gets approved when there's no code: a change to any of it needs a new approval. */
export type AppDetails = { deployedUrl: string | null; systems: { name: string; classification: Classification }[] };
export type Approval = {
  id: string;
  app: PersonRef;
  riskTier: RiskTier;
  state: ApprovalState;
  /** The commit, or the SHA-256 of an upload. */
  code: string;
  uploaded: boolean;
  /** Set when the app has no source, as they were when it was asked. Then `code` only says if they're still the same. */
  details: AppDetails | null;
  /** The number of the pull request, when it's not about the linked branch. */
  pull: number | null;
  requestedBy: string;
  isYours: boolean;
  /** Whether this person can answer it now. */
  waitsForYou: boolean;
  createdAt: string;
};
export type ApprovalDetail = Approval & {
  note: string;
  /** Null when the app has no source. */
  scanId: string | null;
  repoUrl: string | null;
  release: Release | null;
  decisions: { id: string; by: string; decision: "approve" | "decline"; note: string; self: boolean; at: string }[];
  expiresAt: string | null;
  canWithdraw: boolean;
  /** Why this reviewer can't approve it: they asked for it, or already said yes. */
  cannot: "yours" | "decided" | null;
  /** Nobody else here could approve it. */
  alone: boolean;
  /** What was approved before this, to compare with. */
  previous: {
    code: string;
    details: AppDetails | null;
    at: string;
    /** Open findings that are newer than it. */
    found: number;
  } | null;
};

/** What turning on approval for a system would ask for. */
export type SystemApprovalReach = { apps: number };
/** Whether an app may use a system that needs approval. */
export type SystemApproval = {
  id: string;
  app: PersonRef;
  riskTier: RiskTier;
  system: PersonRef;
  state: SystemApprovalState;
  /** Null while only the code says that the app uses it. Someone has to add it to the app before asking. */
  classification: Classification | null;
  /** Empty until someone asks. */
  reason: string;
  requestedBy: string | null;
  requestedAt: string | null;
  isYours: boolean;
  /** Whether this person can answer it now, or owns the app and has to say why it needs the system. */
  waitsForYou: boolean;
  /** Whether this person can ask now, or ask again. */
  canAsk: boolean;
  canDecide: boolean;
  /** Whether this person can take the request back, or end the approval. */
  canWithdraw: boolean;
  decision: { by: string; decision: "approve" | "decline"; note: string; self: boolean; at: string } | null;
  withdrawn: { by: string; note: string; at: string } | null;
  createdAt: string;
};
export type SystemApprovalDetail = SystemApproval & {
  /** What the admin wants to hear when someone asks. */
  systemNote: string;
  /** Where it was found in the code. */
  evidence: string[];
  owner: PersonRef | null;
  /** Nobody else here could approve it. */
  alone: boolean;
  /** Older ones for the same app and system, newest first. */
  earlier: SystemApproval[];
};

export type Waiver = {
  id: string;
  kind: WaiverKind;
  state: WaiverState;
  finding: { id: string; title: string; severity: Severity };
  app: PersonRef;
  riskTier: RiskTier;
  reason: string;
  /** Null when it has no end. */
  days: number | null;
  requestedBy: string;
  isYours: boolean;
  /** Whether this person can answer it now. */
  waitsForYou: boolean;
  /** Whether this person can take it back, or open the finding again. */
  canEnd: boolean;
  decision: { by: string; note: string; self: boolean; at: string } | null;
  expiresAt: string | null;
  createdAt: string;
};
