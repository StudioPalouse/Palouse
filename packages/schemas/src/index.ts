import { z } from "zod";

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

const name = z.string().trim().min(1, "Enter a name").max(120, "Use 120 characters or fewer");
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address"));

/** Only http(s), and no embedded credentials: this value becomes a link. */
export const webUrl = z
  .url({ protocol: /^https?$/, error: "Enter a web address that starts with https://" })
  .max(2000)
  .refine((value) => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password;
  }, "Remove the username and password from the address");

export const dataSourceInput = z.strictObject({ name, classification: z.enum(CLASSIFICATIONS) });
export type DataSourceInput = z.infer<typeof dataSourceInput>;

const appFields = z.strictObject({
  name,
  description: z.string().trim().max(500, "Use 500 characters or fewer"),
  ownerId: z.uuid().nullable(),
  teamId: z.uuid().nullable(),
  builderTool,
  deployedUrl: webUrl.nullable(),
  deployedAt: z.iso.date().nullable(),
  riskTier: z.enum(RISK_TIERS),
  dataSources: z.array(dataSourceInput).max(50),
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
  .refine((v) => !v.deployedUrl || v.urlAuthorized, URL_NOT_AUTHORIZED);
export type CreateAppInput = z.infer<typeof createAppInput>;

export const updateAppInput = appFields
  .partial()
  .extend({ retired: z.boolean().optional() })
  .refine((v) => !v.deployedUrl || v.urlAuthorized, URL_NOT_AUTHORIZED);
export type UpdateAppInput = z.infer<typeof updateAppInput>;

export const createPersonInput = z.strictObject({ name, email: email.nullable().optional() });
export type CreatePersonInput = z.infer<typeof createPersonInput>;
export const createTeamInput = z.strictObject({ name });
export type CreateTeamInput = z.infer<typeof createTeamInput>;

export const createInvitationInput = z.strictObject({ email, role: z.enum(ROLES) });
export type CreateInvitationInput = z.infer<typeof createInvitationInput>;
export const updateMemberInput = z.strictObject({ role: z.enum(ROLES) });

export const invitationTokenInput = z.strictObject({ token: z.string().min(20).max(200) });
export const PASSWORD_MIN = 12;
export const acceptInvitationInput = invitationTokenInput.extend({
  name: name.optional(),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters`).max(128).optional(),
});

// What the API returns. Dates are ISO strings.
export type PersonRef = { id: string; name: string };
export type App = {
  id: string;
  slug: string;
  name: string;
  description: string;
  owner: PersonRef | null;
  team: PersonRef | null;
  builderTool: BuilderTool;
  sourceKind: SourceKind;
  deployedUrl: string | null;
  deployedAt: string | null;
  riskTier: RiskTier;
  status: AppStatus;
  dataSources: { name: string; classification: Classification }[];
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
};
export type Person = PersonRef & { email: string | null; hasLogin: boolean };
export type Team = PersonRef;
export type Member = { id: string; name: string; email: string; role: Role; joinedAt: string; isYou: boolean };
export type Invitation = { id: string; email: string; role: Role; expiresAt: string };
export type Organization = { id: string; name: string; slug: string; role: Role };
export type Me = { user: { id: string; name: string; email: string }; organizations: Organization[] };
export type AuditEvent = {
  id: string;
  seq: number;
  at: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  entityName: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};
export type AuditCheck = { ok: true; count: number } | { ok: false; brokenAt: number };
