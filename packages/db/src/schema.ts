import type { Policy, PolicyFacts, Snapshot } from "@palouse/policy";
import {
  AGENT_ACCESS,
  AI_EVENT_TYPES,
  AI_REQUEST_KINDS,
  AI_REQUEST_STATUSES,
  AI_STEP_STATUSES,
  type AppDetails,
  type AppSystemInput,
  ARTIFACT_STATUSES,
  ARTIFACT_TYPES,
  CAPABILITY_RULINGS,
  type CheckResult,
  COST_PERIODS,
  CRITICALITIES,
  type DesignSystemContent,
  type Detected,
  type FindingReview,
  INCIDENT_IMPACTS,
  INCIDENT_STATUSES,
  LIFECYCLES,
  type Module,
  OWNER_KINDS,
  type Package,
  type PackageGap,
  PROPOSAL_STATES,
  RELEASE_OUTCOMES,
  REVIEW_STATUSES,
  type ReviewDays,
  RISK_LEVELS,
  ROLLOUT_STATUSES,
  SCAN_STEPS,
  SCAN_TRIGGERS,
  type ScanCounts,
  type ScanReview,
  type ScanStandards,
  type SeenAgentFile,
  STAGE_RULES,
  type StandardContent,
  type StandardRef,
  SUPPORT_KINDS,
  SYSTEM_KINDS,
  SYSTEM_STATUSES,
  TOKEN_SCOPES,
  TRAINING_ANSWERS,
  USE_CASE_STATUSES,
} from "@palouse/schemas";
import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow();
const bytes = customType<{ data: Buffer }>({ dataType: () => "bytea" });

// Sign-in tables, owned by Better Auth. Not tied to one organization.
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
  /** Set once, when the person puts two-step sign-in off or first turns it on. Nobody can put it off twice. */
  twoStepSkipUntil: at("two_step_skip_until"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: at("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /** When the person last entered a code during this session. */
    confirmedAt: at("confirmed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);
/** Authenticator apps. Better Auth encrypts the secret and backup codes with BETTER_AUTH_SECRET. */
export const twoFactor = pgTable("two_factor", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  secret: text("secret").notNull(),
  backupCodes: text("backup_codes").notNull(),
  verified: boolean("verified").notNull().default(false),
  failedVerificationCount: integer("failed_verification_count").notNull().default(0),
  lockedUntil: at("locked_until"),
});
export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: at("access_token_expires_at"),
    refreshTokenExpiresAt: at("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);
export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.identifier)],
);

// How agents sign in, owned by Better Auth too. The names follow its own list of tables. Which organization an agent
// reaches isn't here: that's agent_connection, which is ours.
const userRef = () => text("user_id").references(() => user.id, { onDelete: "cascade" });
const clientRef = () =>
  text("client_id")
    .notNull()
    .references((): AnyPgColumn => oauthClient.clientId, { onDelete: "cascade" });
const sessionRef = () => text("session_id").references(() => session.id, { onDelete: "set null" });

/** Signs the tokens agents get. Better Auth encrypts the private half with BETTER_AUTH_SECRET. */
export const jwks = pgTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  alg: text("alg"),
  crv: text("crv"),
  createdAt: at("created_at").notNull(),
  expiresAt: at("expires_at"),
});

/** Agents that asked to connect. Anyone can add one, so what it says about itself is only a claim. */
export const oauthClient = pgTable(
  "oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes").array().default(sql`'{}'::text[]`),
    userId: userRef(),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean("backchannel_logout_session_required"),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
    createdAt: at("created_at"),
    updatedAt: at("updated_at"),
  },
  (t) => [index().on(t.userId)],
);

/** What a token can be for. There is one: /mcp. */
export const oauthResource = pgTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required").default(false),
  disabled: boolean("disabled").default(false),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
  createdAt: at("created_at"),
  updatedAt: at("updated_at"),
});

export const oauthClientResource = pgTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: clientRef(),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: at("created_at"),
  },
  (t) => [index().on(t.clientId), index().on(t.resourceId)],
);

export const oauthRefreshToken = pgTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: clientRef(),
    sessionId: sessionRef(),
    userId: userRef().notNull(),
    /** Names the agent_connection it belongs to. See packages/core/src/agent-connections.ts. */
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    expiresAt: at("expires_at"),
    revoked: at("revoked"),
    rotatedAt: at("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: at("rotation_replay_expires_at"),
    authTime: at("auth_time"),
    confirmation: jsonb("confirmation"),
    createdAt: at("created_at"),
  },
  (t) => [index().on(t.clientId), index().on(t.sessionId), index().on(t.userId), index().on(t.authorizationCodeId)],
);

/** Stays empty in practice: tokens for /mcp are signed, not stored. */
export const oauthAccessToken = pgTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").unique(),
    clientId: clientRef(),
    sessionId: sessionRef(),
    userId: userRef(),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, { onDelete: "cascade" }),
    scopes: text("scopes").array().notNull(),
    expiresAt: at("expires_at"),
    revoked: at("revoked"),
    confirmation: jsonb("confirmation"),
    createdAt: at("created_at"),
  },
  (t) => [
    index().on(t.clientId),
    index().on(t.sessionId),
    index().on(t.userId),
    index().on(t.authorizationCodeId),
    index().on(t.refreshId),
  ],
);

/** What a person allowed an agent to do, for one connection. */
export const oauthConsent = pgTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: clientRef(),
    userId: userRef(),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: at("created_at"),
    updatedAt: at("updated_at"),
  },
  (t) => [index().on(t.clientId), index().on(t.userId)],
);

/** Proofs of identity that agents already used, kept until they expire so none works twice. */
export const oauthClientAssertion = pgTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: at("expires_at").notNull(),
});

/** How many times something was tried lately, such as signing in as one person. The key is a hash. */
export const attempt = pgTable("attempt", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  startedAt: at("started_at").notNull().defaultNow(),
});

/** Sign-ins and refusals, for looking into a stolen account. The app can only add to it. */
export const securityEvent = pgTable(
  "security_event",
  {
    id: id(),
    at: at("at").notNull().defaultNow(),
    type: text("type").notNull(),
    ok: boolean("ok").notNull(),
    userId: text("user_id"),
    email: text("email"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    detail: text("detail"),
  },
  (t) => [index().on(t.at), index().on(t.userId, t.at)],
);

export const organization = pgTable(
  "organization",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    /** The part after the @ in the address of whoever signed up. Empty when it was set up another way. */
    domain: text("domain"),
    /** Whether members need two-step sign-in too. Admins and reviewers always do. */
    requireTwoStep: boolean("require_two_step").notNull().default(false),
    /** Whether scans may send code to Anthropic for the AI review. Only an admin can turn it on. */
    aiReview: boolean("ai_review").notNull().default(false),
    /** When an admin finished the first choices. */
    onboardedAt: at("onboarded_at"),
    /** Nobody can open it from then on. Everything in it is erased six months later. */
    deletedAt: at("deleted_at"),
    /** Closed to everyone by Studio Palouse, until it's opened again. Nothing is erased. */
    suspendedAt: at("suspended_at"),
    createdAt: createdAt(),
  },
  // A company that deleted its organization can start again.
  (t) => [uniqueIndex("organization_domain").on(t.domain).where(sql`deleted_at is null`)],
);

// Tenant tables. Each one has organization_id and row-level security (see the
// row-level security migration), and foreign keys between them include
// organization_id so a row can't point at another tenant's row.
const org = () =>
  uuid("organization_id")
    .notNull()
    .references((): AnyPgColumn => organization.id, { onDelete: "cascade" });

/**
 * Kept apart from the organization, because staff can read every column there. No row means that nothing was chosen.
 */
export const organizationSettings = pgTable("organization_settings", {
  organizationId: org().primaryKey(),
  /** The modules an admin chose. */
  modules: text("modules").array().$type<Module[]>().notNull().default(sql`'{}'::text[]`),
  /** When an admin put the getting-started checklist away, for all of them. */
  checklistDismissedAt: at("checklist_dismissed_at"),
  /** Base images that apps may be built on, such as "node:22-*". Empty means that nobody checks. */
  baseImages: jsonb("base_images").$type<string[]>().notNull().default([]),
  /** Whether the AI review also reads each push, and not only the scans that a person starts. */
  aiReviewPushes: boolean("ai_review_pushes").notNull().default(false),
  /** Whether people may approve a release they asked for themselves. */
  selfApproval: boolean("self_approval").notNull().default(false),
  /** How often an owner says that an app is still needed, in days. Null for what Palouse comes with. */
  reviewDays: jsonb("review_days").$type<ReviewDays>(),
});

export const member = pgTable(
  "member",
  {
    id: id(),
    organizationId: org(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["admin", "reviewer", "member"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.userId), index().on(t.userId)],
);

/** Lets a script or an agent act as one member of one organization. It goes when the membership does. */
export const apiToken = pgTable(
  "api_token",
  {
    id: id(),
    organizationId: org(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    scope: text("scope", { enum: TOKEN_SCOPES }).notNull(),
    /** The one app that it can send results for. */
    appId: uuid("app_id"),
    hash: text("hash").notNull().unique(),
    ending: text("ending").notNull(),
    createdAt: createdAt(),
    expiresAt: at("expires_at").notNull(),
    lastUsedAt: at("last_used_at"),
  },
  (t) => [
    index().on(t.organizationId, t.userId),
    check("api_token_app", sql`(scope = 'results:write') = (app_id is not null)`),
    foreignKey({
      columns: [t.organizationId, t.userId],
      foreignColumns: [member.organizationId, member.userId],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);

/**
 * An agent that one member connected to one organization by signing in. Every call looks it up, so deleting it stops
 * the agent at once. It goes when the membership does.
 */
export const agentConnection = pgTable(
  "agent_connection",
  {
    id: id(),
    organizationId: org(),
    userId: text("user_id").notNull(),
    clientId: text("client_id").notNull(),
    /** What the agent calls itself. */
    name: text("name").notNull(),
    /** The website that vouches for the name, when there is one. */
    website: text("website"),
    access: text("access", { enum: AGENT_ACCESS }).notNull(),
    connectedAt: at("connected_at").notNull().defaultNow(),
    lastUsedAt: at("last_used_at"),
  },
  (t) => [
    unique().on(t.organizationId, t.userId, t.clientId),
    foreignKey({
      columns: [t.organizationId, t.userId],
      foreignColumns: [member.organizationId, member.userId],
    }).onDelete("cascade"),
  ],
);

export const invitation = pgTable(
  "invitation",
  {
    id: id(),
    organizationId: org(),
    email: text("email").notNull(),
    role: text("role", { enum: ["admin", "reviewer", "member"] }).notNull(),
    /** Requested means that the person asked to join. Nobody holds a link for it. */
    status: text("status", { enum: ["pending", "accepted", "revoked", "requested"] })
      .notNull()
      .default("pending"),
    tokenHash: text("token_hash").notNull().unique(),
    /** Empty for the first admin's, which no person sent. */
    invitedBy: text("invited_by"),
    expiresAt: at("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.organizationId, t.email)],
);

export const team = pgTable(
  "team",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Null for the organization's default. */
    designSystemId: uuid("design_system_id"),
    /** Null to follow the newest. */
    designSystemVersion: integer("design_system_version"),
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.name),
    foreignKey({
      columns: [t.organizationId, t.designSystemId],
      foreignColumns: [designSystem.organizationId, designSystem.id],
    }),
  ],
);

/** How a company's apps look. Teams follow the default, or one that an admin chose for them. */
export const designSystem = pgTable(
  "design_system",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    /** The one that counts, in design_system_version. Null until something is published. */
    version: integer("version"),
    /** What an admin is working on. Nobody builds with it. */
    draft: jsonb("draft").$type<DesignSystemContent>(),
    draftRevision: integer("draft_revision").notNull().default(0),
    draftBy: text("draft_by"),
    draftAt: at("draft_at"),
    createdAt: createdAt(),
    deletedAt: at("deleted_at"),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    uniqueIndex("design_system_one_default").on(t.organizationId).where(sql`${t.isDefault}`),
  ],
);

/** A logo or an icon. Insert-only, because versions name them. */
export const designSystemFile = pgTable(
  "design_system_file",
  {
    id: id(),
    organizationId: org(),
    designSystemId: uuid("design_system_id").notNull(),
    contentType: text("content_type").notNull(),
    sha256: text("sha256").notNull(),
    image: bytes("image").notNull(),
    addedBy: text("added_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.designSystemId, t.sha256),
    foreignKey({
      columns: [t.organizationId, t.designSystemId],
      foreignColumns: [designSystem.organizationId, designSystem.id],
    }).onDelete("cascade"),
  ],
);

/** What a design system said, and since when. Insert-only. */
export const designSystemVersion = pgTable(
  "design_system_version",
  {
    organizationId: org(),
    designSystemId: uuid("design_system_id").notNull(),
    version: integer("version").notNull(),
    content: jsonb("content").$type<DesignSystemContent>().notNull(),
    note: text("note").notNull().default(""),
    publishedBy: text("published_by").notNull(),
    publishedAt: at("published_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.designSystemId, t.version] }),
    foreignKey({
      columns: [t.organizationId, t.designSystemId],
      foreignColumns: [designSystem.organizationId, designSystem.id],
    }).onDelete("cascade"),
  ],
);

export const person = pgTable(
  "person",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    email: text("email"),
    /** Their job title. */
    title: text("title"),
    teamId: uuid("team_id"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    /** When an admin removed them. Someone who never had a login has none, and that's fine for an owner. */
    leftAt: at("left_at"),
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.email),
    index().on(t.organizationId, t.teamId),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [team.organizationId, team.id] }),
  ],
);

export const app = pgTable(
  "app",
  {
    id: id(),
    organizationId: org(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    ownerId: uuid("owner_id"),
    teamId: uuid("team_id"),
    builderTool: text("builder_tool").notNull().default("unknown"),
    sourceKind: text("source_kind", { enum: ["github", "upload", "url"] }).notNull(),
    deployedUrl: text("deployed_url"),
    deployedAt: date("deployed_at"),
    /** Who confirmed that this address may be checked, and when. */
    urlAuthorizedBy: text("url_authorized_by"),
    urlAuthorizedAt: at("url_authorized_at"),
    riskTier: text("risk_tier", { enum: ["personal", "team", "business-critical"] }).notNull(),
    retiredAt: at("retired_at"),
    /** When its owner should say that it's still needed, and when someone last did. See app-owners.ts. */
    reviewDueAt: at("review_due_at").notNull().default(sql`now() + interval '180 days'`),
    reviewedAt: at("reviewed_at"),
    /** How many times people were asked about that date. */
    reviewTold: integer("review_told").notNull().default(0),
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdBy: text("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.slug),
    foreignKey({ columns: [t.organizationId, t.ownerId], foreignColumns: [person.organizationId, person.id] }),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [team.organizationId, team.id] }),
  ],
);

/**
 * A system that apps connect to, such as NetSuite. A scan or an app form adds one with only a name. The rest is for
 * the Systems module, and stays as it was when the module is turned off.
 */
/** A company behind systems and services, and who to call there. */
export const vendor = pgTable(
  "vendor",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    /** From vendorKey, so "Microsoft" and "Microsoft Corporation" are one vendor. */
    nameKey: text("name_key").notNull(),
    website: text("website"),
    statusPageUrl: text("status_page_url"),
    securityUrl: text("security_url"),
    contactName: text("contact_name"),
    contactEmail: text("contact_email"),
    contactPhone: text("contact_phone"),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.id), unique().on(t.organizationId, t.nameKey)],
);

export const system = pgTable(
  "system",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    /** The name without case, spaces or punctuation, so "Net Suite" and "NetSuite" are one system. */
    nameKey: text("name_key").notNull(),
    kind: text("kind", { enum: SYSTEM_KINDS }).notNull().default("system"),
    description: text("description").notNull().default(""),
    category: text("category"),
    vendorId: uuid("vendor_id"),
    /** A copy of the vendor's name, for lists and search. Whatever renames the vendor changes it here too. */
    vendorName: text("vendor_name"),
    url: text("url"),
    statusPageUrl: text("status_page_url"),
    lifecycle: text("lifecycle", { enum: LIFECYCLES }).notNull().default("active"),
    criticality: text("criticality", { enum: CRITICALITIES }).notNull().default("medium"),
    isPlatform: boolean("is_platform").notNull().default(false),
    supportKind: text("support_kind", { enum: SUPPORT_KINDS }),
    supportContact: text("support_contact"),
    supportTeamId: uuid("support_team_id"),
    renewalDate: date("renewal_date"),
    noticeDays: integer("notice_days"),
    /** A whole number of the currency's smallest unit, such as cents. The three go together. */
    costAmount: bigint("cost_amount", { mode: "number" }),
    costCurrency: text("cost_currency"),
    costPeriod: text("cost_period", { enum: COST_PERIODS }),
    seats: integer("seats"),
    contractUrl: text("contract_url"),
    /** An app that uses it needs a yes from a reviewer. Only an admin can change this. */
    needsApproval: boolean("needs_approval").notNull().default(false),
    /** What to say when asking. */
    approvalNote: text("approval_note").notNull().default(""),
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.nameKey),
    index().on(t.organizationId, t.vendorId),
    check("system_cost_whole", sql`num_nulls(${t.costAmount}, ${t.costCurrency}, ${t.costPeriod}) in (0, 3)`),
    foreignKey({ columns: [t.organizationId, t.supportTeamId], foreignColumns: [team.organizationId, team.id] }),
    foreignKey({ columns: [t.organizationId, t.vendorId], foreignColumns: [vendor.organizationId, vendor.id] }),
  ],
);

/** Who looks after a system. Someone here who can sign in may change it, so this is a permission too. */
export const systemOwner = pgTable(
  "system_owner",
  {
    id: id(),
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    personId: uuid("person_id").notNull(),
    kind: text("kind", { enum: OWNER_KINDS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.systemId, t.personId, t.kind),
    index().on(t.organizationId, t.personId),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
    foreignKey({ columns: [t.organizationId, t.personId], foreignColumns: [person.organizationId, person.id] }),
  ],
);

/** What owners tell everyone about a system. The newest one says how it is now. */
export const systemUpdate = pgTable(
  "system_update",
  {
    id: id(),
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    status: text("status", { enum: SYSTEM_STATUSES }).notNull(),
    message: text("message").notNull(),
    userId: text("user_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.organizationId, t.systemId, t.createdAt),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/** A logo that someone uploaded. Without one, the system has the icon of its website. */
export const systemLogo = pgTable(
  "system_logo",
  {
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    contentType: text("content_type").notNull(),
    image: bytes("image").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.systemId] }),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/**
 * Icons fetched from websites. Each organization has its own copy, so none can tell what another one looked up.
 * Without an image, the last try found nothing.
 */
export const siteIcon = pgTable(
  "site_icon",
  {
    organizationId: org(),
    domain: text("domain").notNull(),
    contentType: text("content_type"),
    image: bytes("image"),
    sourceUrl: text("source_url"),
    fetchedAt: at("fetched_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.domain] })],
);

export const appSystem = pgTable(
  "app_system",
  {
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    systemId: uuid("system_id").notNull(),
    /** The most sensitive data the app handles in this system. */
    classification: text("classification", { enum: ["public", "internal", "confidential", "regulated"] }).notNull(),
    /** Where it was found in the code. Empty when a person added it. */
    evidence: jsonb("evidence").$type<string[]>().notNull().default([]),
    /** It was found in the code once, and the last complete scan didn't see it. */
    missing: boolean("missing").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.appId, t.systemId] }),
    index().on(t.organizationId, t.systemId),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/**
 * Whether an app may use a system that needs approval. The row that hasn't ended is the one that counts. It ends when
 * the app stops using the system or its data gets more sensitive, so an old answer never comes back.
 */
export const systemApproval = pgTable(
  "system_approval",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    systemId: uuid("system_id").notNull(),
    /** How sensitive the data was when it was asked. Null while only the code says that the app uses it. */
    classification: text("classification", { enum: ["public", "internal", "confidential", "regulated"] }),
    state: text("state", { enum: ["waiting", "approved", "declined", "withdrawn"] })
      .notNull()
      .default("waiting"),
    /** Palouse starts a request without a reason. Nobody can approve it until someone gives one. */
    requestedBy: text("requested_by"),
    requestedAt: at("requested_at"),
    reason: text("reason").notNull().default(""),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    note: text("note").notNull().default(""),
    /** They asked for it themselves, which an admin allowed. */
    self: boolean("self").notNull().default(false),
    withdrawnBy: text("withdrawn_by"),
    withdrawnAt: at("withdrawn_at"),
    withdrawnNote: text("withdrawn_note").notNull().default(""),
    endedAt: at("ended_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.systemId),
    uniqueIndex("system_approval_current").on(t.organizationId, t.appId, t.systemId).where(sql`ended_at is null`),
    // An approval that nobody asked for or gave isn't possible, whatever the code does.
    check(
      "system_approval_given",
      sql`state <> 'approved' or (requested_by is not null and reason <> '' and classification is not null and decided_by is not null and decided_at is not null)`,
    ),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [t.organizationId, t.systemId],
      foreignColumns: [system.organizationId, system.id],
    }).onDelete("cascade"),
  ],
);

/** Systems that the last scan of an app saw in its code. Only suggestions, until someone adds one to the app. */
export const seenSystem = pgTable(
  "seen_system",
  {
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    nameKey: text("name_key").notNull(),
    name: text("name").notNull(),
    evidence: jsonb("evidence").$type<string[]>().notNull(),
    /** What it was recognized by, without places. When someone said no, only something new here asks again. */
    signs: jsonb("signs").$type<string[]>().notNull(),
    dismissed: boolean("dismissed").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.appId, t.nameKey] }),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** Hosts that the last scan saw an app call, and that nobody has a name for yet. */
export const seenHost = pgTable(
  "seen_host",
  {
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    host: text("host").notNull(),
    places: jsonb("places").$type<string[]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.appId, t.host] }),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** The packages in an app's lockfiles, from the last scan that could list them. */
export const packageList = pgTable(
  "package_list",
  {
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    scanId: uuid("scan_id").notNull(),
    listedAt: at("listed_at").notNull(),
    /** Files whose packages aren't in the list, and why. */
    missing: jsonb("missing").$type<{ path: string; why: PackageGap }[]>().notNull(),
    /** There were more than we keep. */
    cut: boolean("cut").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.appId] }),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);
export const appPackage = pgTable(
  "app_package",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    /** The type in a package URL, such as "npm" or "pypi". */
    ecosystem: text("ecosystem").notNull(),
    name: text("name").notNull(),
    /** For searching: small letters, and one spelling for each Python package. */
    nameKey: text("name_key").notNull(),
    version: text("version").notNull(),
    path: text("path").notNull(),
    direct: boolean("direct"),
    dev: boolean("dev").notNull(),
  },
  (t) => [
    index().on(t.organizationId, t.appId),
    index().on(t.organizationId, t.nameKey),
    foreignKey({
      columns: [t.organizationId, t.appId],
      foreignColumns: [packageList.organizationId, packageList.appId],
    }).onDelete("cascade"),
  ],
);

/** Other ways that code points to a system: the hosts it answers on, and names it had before. */
export const systemAlias = pgTable(
  "system_alias",
  {
    organizationId: org(),
    kind: text("kind", { enum: ["host", "name"] }).notNull(),
    /** A host, or a name the way systemKey writes it. */
    value: text("value").notNull(),
    systemId: uuid("system_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.kind, t.value] }),
    index().on(t.organizationId, t.systemId),
    foreignKey({
      columns: [t.organizationId, t.systemId],
      foreignColumns: [system.organizationId, system.id],
    }).onDelete("cascade"),
  ],
);

const reviewColumns = () => ({
  /** A declined one is only there for whoever sent it in. */
  reviewStatus: text("review_status", { enum: REVIEW_STATUSES }).notNull(),
  submittedBy: text("submitted_by").notNull(),
  /** Why it was declined. */
  reviewNote: text("review_note"),
  /** Goes up with every change, so nobody approves something they haven't read. */
  version: integer("version").notNull().default(1),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** What the business uses its systems for. */
export const useCase = pgTable(
  "use_case",
  {
    id: id(),
    organizationId: org(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    businessValue: text("business_value").notNull().default(""),
    status: text("status", { enum: USE_CASE_STATUSES }).notNull().default("active"),
    teamId: uuid("team_id"),
    ...reviewColumns(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.reviewStatus),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [team.organizationId, team.id] }),
  ],
);

export const useCaseSystem = pgTable(
  "use_case_system",
  { organizationId: org(), useCaseId: uuid("use_case_id").notNull(), systemId: uuid("system_id").notNull() },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.useCaseId, t.systemId] }),
    index().on(t.organizationId, t.systemId),
    foreignKey({
      columns: [t.organizationId, t.useCaseId],
      foreignColumns: [useCase.organizationId, useCase.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/** A flow, form, bot or report that someone built on a system. */
export const artifact = pgTable(
  "artifact",
  {
    id: id(),
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    name: text("name").notNull(),
    type: text("type", { enum: ARTIFACT_TYPES }).notNull().default("other"),
    description: text("description").notNull().default(""),
    url: text("url"),
    externalId: text("external_id"),
    environment: text("environment"),
    status: text("status", { enum: ARTIFACT_STATUSES }).notNull().default("active"),
    ownerId: uuid("owner_id"),
    /** The app it was registered as. */
    appId: uuid("app_id"),
    ...reviewColumns(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.appId),
    index().on(t.organizationId, t.systemId),
    index().on(t.organizationId, t.reviewStatus),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
    foreignKey({ columns: [t.organizationId, t.ownerId], foreignColumns: [person.organizationId, person.id] }),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }),
  ],
);

export const useCaseArtifact = pgTable(
  "use_case_artifact",
  { organizationId: org(), useCaseId: uuid("use_case_id").notNull(), artifactId: uuid("artifact_id").notNull() },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.useCaseId, t.artifactId] }),
    index().on(t.organizationId, t.artifactId),
    foreignKey({
      columns: [t.organizationId, t.useCaseId],
      foreignColumns: [useCase.organizationId, useCase.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.artifactId],
      foreignColumns: [artifact.organizationId, artifact.id],
    }).onDelete("cascade"),
  ],
);

/** A security problem at a vendor. */
export const incident = pgTable(
  "incident",
  {
    id: id(),
    organizationId: org(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    severity: text("severity", { enum: CRITICALITIES }).notNull().default("medium"),
    status: text("status", { enum: INCIDENT_STATUSES }).notNull().default("investigating"),
    occurredOn: date("occurred_on"),
    vendorId: uuid("vendor_id"),
    sourceUrl: text("source_url"),
    references: text("references"),
    resolvedAt: at("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.vendorId),
    foreignKey({ columns: [t.organizationId, t.vendorId], foreignColumns: [vendor.organizationId, vendor.id] }),
  ],
);

/** One round of the decision on an AI tool. The stages take turns, by position. */
export const aiCouncilStage = pgTable(
  "ai_council_stage",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    position: integer("position").notNull(),
    rule: text("rule", { enum: STAGE_RULES }).notNull().default("any"),
    /** Requests with less risk than this skip it. */
    lowestRisk: text("lowest_risk", { enum: RISK_LEVELS }).notNull().default("low"),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.id)],
);

/** Who decides in a stage. It goes when the membership does. */
export const aiCouncilMember = pgTable(
  "ai_council_member",
  { organizationId: org(), stageId: uuid("stage_id").notNull(), userId: text("user_id").notNull() },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.stageId, t.userId] }),
    index().on(t.userId),
    foreignKey({
      columns: [t.organizationId, t.stageId],
      foreignColumns: [aiCouncilStage.organizationId, aiCouncilStage.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.userId],
      foreignColumns: [member.organizationId, member.userId],
    }).onDelete("cascade"),
  ],
);

/** Someone asking to use an AI tool. Everyone in the organization can read these. */
export const aiRequest = pgTable(
  "ai_request",
  {
    id: id(),
    organizationId: org(),
    title: text("title").notNull(),
    vendor: text("vendor"),
    url: text("url"),
    kind: text("kind", { enum: AI_REQUEST_KINDS }).notNull().default("new_tool"),
    systemId: uuid("system_id"),
    teamId: uuid("team_id"),
    requestedBy: text("requested_by").notNull(),
    capability: text("capability").notNull(),
    businessCase: text("business_case").notNull(),
    dataDescription: text("data_description").notNull().default(""),
    expectedUsers: integer("expected_users"),
    estimatedCost: text("estimated_cost"),
    personalData: boolean("personal_data").notNull().default(false),
    confidentialData: boolean("confidential_data").notNull().default(false),
    writeAccess: boolean("write_access").notNull().default(false),
    autonomous: boolean("autonomous").notNull().default(false),
    customerFacing: boolean("customer_facing").notNull().default(false),
    peopleDecisions: boolean("people_decisions").notNull().default(false),
    trainsOnData: text("trains_on_data", { enum: TRAINING_ANSWERS }).notNull().default("unknown"),
    riskLevel: text("risk_level", { enum: RISK_LEVELS }).notNull(),
    status: text("status", { enum: AI_REQUEST_STATUSES }).notNull().default("in_review"),
    /** From every approval together, once it's approved. */
    conditions: text("conditions").notNull().default(""),
    resultSystemId: uuid("result_system_id"),
    decidedAt: at("decided_at"),
    /** Goes up with every change, so nobody decides on something they haven't read. */
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.status),
    index().on(t.organizationId, t.systemId),
    index().on(t.organizationId, t.resultSystemId),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [team.organizationId, team.id] }),
    foreignKey({ columns: [t.organizationId, t.resultSystemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/** A stage as it was when the request was sent, so a later change to the council doesn't alter it. */
export const aiRequestStep = pgTable(
  "ai_request_step",
  {
    id: id(),
    organizationId: org(),
    requestId: uuid("request_id").notNull(),
    /** Empty for an admin's approval, and once the stage is deleted. Admins decide then. */
    stageId: uuid("stage_id"),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    rule: text("rule", { enum: STAGE_RULES }).notNull(),
    status: text("status", { enum: AI_STEP_STATUSES }).notNull().default("waiting"),
    startedAt: at("started_at"),
    finishedAt: at("finished_at"),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.requestId, t.position),
    index().on(t.organizationId, t.stageId),
    foreignKey({
      columns: [t.organizationId, t.requestId],
      foreignColumns: [aiRequest.organizationId, aiRequest.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.stageId],
      foreignColumns: [aiCouncilStage.organizationId, aiCouncilStage.id],
    }),
  ],
);

/** What happened to a request, in order. Rows are only ever added. */
export const aiRequestEvent = pgTable(
  "ai_request_event",
  {
    id: id(),
    organizationId: org(),
    requestId: uuid("request_id").notNull(),
    number: integer("number").notNull(),
    /** Emptied by the database when the stages are planned again. The migration says how. */
    stepId: uuid("step_id"),
    /** What the stage was called then. */
    stage: text("stage"),
    type: text("type", { enum: AI_EVENT_TYPES }).notNull(),
    userId: text("user_id").notNull(),
    comment: text("comment").notNull().default(""),
    conditions: text("conditions").notNull().default(""),
    /** They decided on their own request. */
    own: boolean("own").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.requestId, t.number),
    index().on(t.organizationId, t.stepId),
    foreignKey({
      columns: [t.organizationId, t.requestId],
      foreignColumns: [aiRequest.organizationId, aiRequest.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.stepId],
      foreignColumns: [aiRequestStep.organizationId, aiRequestStep.id],
    }).onDelete("set null"),
  ],
);

/** Having one is what makes a system an AI tool. */
export const aiProfile = pgTable(
  "ai_profile",
  {
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    riskLevel: text("risk_level", { enum: RISK_LEVELS }).notNull().default("medium"),
    approvedAt: at("approved_at"),
    reviewDue: date("review_due"),
    expectedUsers: integer("expected_users"),
    conditions: text("conditions").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.systemId] }),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/** Something an AI tool may or may not be used for. */
export const aiCapability = pgTable(
  "ai_capability",
  {
    id: id(),
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    name: text("name").notNull(),
    ruling: text("ruling", { enum: CAPABILITY_RULINGS }).notNull().default("approved"),
    notes: text("notes").notNull().default(""),
    /** The request that it was approved in. */
    requestId: uuid("request_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.organizationId, t.systemId),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
    foreignKey({ columns: [t.organizationId, t.requestId], foreignColumns: [aiRequest.organizationId, aiRequest.id] }),
  ],
);

/** How many people used an AI tool, as counted on one day. */
export const aiUsage = pgTable(
  "ai_usage",
  {
    id: id(),
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    day: date("day").notNull(),
    activeUsers: integer("active_users").notNull(),
    licensedSeats: integer("licensed_seats"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.systemId, t.day),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/** How far a team is with an AI tool. No row means that it hasn't started. */
export const aiRollout = pgTable(
  "ai_rollout",
  {
    organizationId: org(),
    systemId: uuid("system_id").notNull(),
    teamId: uuid("team_id").notNull(),
    status: text("status", { enum: ROLLOUT_STATUSES }).notNull(),
    adoptedAt: at("adopted_at"),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.systemId, t.teamId] }),
    index().on(t.organizationId, t.teamId),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
    foreignKey({ columns: [t.organizationId, t.teamId], foreignColumns: [team.organizationId, team.id] }),
  ],
);

/** What an incident means for one system. */
export const incidentImpact = pgTable(
  "incident_impact",
  {
    id: id(),
    organizationId: org(),
    incidentId: uuid("incident_id").notNull(),
    systemId: uuid("system_id").notNull(),
    impact: text("impact", { enum: INCIDENT_IMPACTS }).notNull().default("unknown"),
    vendorResponse: text("vendor_response").notNull().default(""),
    notes: text("notes").notNull().default(""),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.incidentId, t.systemId),
    index().on(t.organizationId, t.systemId),
    foreignKey({
      columns: [t.organizationId, t.incidentId],
      foreignColumns: [incident.organizationId, incident.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.organizationId, t.systemId], foreignColumns: [system.organizationId, system.id] }),
  ],
);

/** A GitHub account that Palouse is installed on. Tokens are made when needed and never stored. */
export const sourceConnection = pgTable(
  "source_connection",
  {
    id: id(),
    organizationId: org(),
    provider: text("provider", { enum: ["github"] }).notNull(),
    installationId: text("installation_id").notNull(),
    accountLogin: text("account_login").notNull(),
    accountType: text("account_type", { enum: ["User", "Organization"] }).notNull(),
    /** When GitHub stopped letting Palouse in, because it was uninstalled or paused there. */
    removedAt: at("removed_at"),
    /** Permissions that Palouse asks for and nobody at the account has approved yet. Null until it was looked up. */
    missingPermissions: text("missing_permissions").array(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.provider, t.installationId)],
);

/** Where people sign in at the customer's company. Only which tenant it is: Palouse's own secret opens it. */
export const identityConnection = pgTable(
  "identity_connection",
  {
    id: id(),
    organizationId: org(),
    provider: text("provider", { enum: ["entra"] }).notNull(),
    tenantId: text("tenant_id").notNull(),
    connectedBy: text("connected_by").references(() => user.id, { onDelete: "set null" }),
    lastCheckedAt: at("last_checked_at"),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.provider)],
);

const repoColumns = () => ({
  provider: text("provider", { enum: ["github"] }).notNull(),
  /** The provider's own id, which survives renames. */
  repoId: text("repo_id").notNull(),
  fullName: text("full_name").notNull(),
  private: boolean("private").notNull(),
  branch: text("branch").notNull(),
  /** The app's folder, or "" when it's the whole repository. */
  folder: text("folder").notNull(),
  commit: text("commit").notNull(),
  detected: jsonb("detected").$type<Detected>().notNull(),
});

/** What reading a repository found, kept for a day until someone confirms it. */
export const repoInspection = pgTable(
  "repo_inspection",
  {
    id: id(),
    organizationId: org(),
    createdBy: text("created_by").notNull(),
    ...repoColumns(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.organizationId, t.createdAt)],
);

export const appSource = pgTable(
  "app_source",
  {
    appId: uuid("app_id").notNull(),
    organizationId: org(),
    ...repoColumns(),
    readAt: at("read_at").notNull(),
    /** Why the repo can't be read now, as far as GitHub told us. */
    problem: text("problem", { enum: ["gone", "private"] }),
    /** When GitHub last said that the branch has new code. */
    pushedAt: at("pushed_at"),
    /** Whether the result shows on GitHub, or why not. Null until Palouse tried. */
    checkState: text("check_state", { enum: ["shown", "not_allowed", "no_access"] }),
    /** Whether GitHub waits for the check before a merge. Null when it can't be told. */
    checkRequired: boolean("check_required"),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.appId] }),
    unique().on(t.organizationId, t.provider, t.repoId, t.folder),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** Insert-only for the app role. Each row carries the hash of the one before it. */
export const auditEvent = pgTable(
  "audit_event",
  {
    id: id(),
    organizationId: org(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    at: at("at").notNull(),
    actorUserId: text("actor_user_id"),
    /** Empty for a person, whose name is looked up from the id. Older entries have it here. */
    actorName: text("actor_name").notNull(),
    /** The name of the API token, when one was used. */
    actorToken: text("actor_token"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    /** Empty for a person, as above. */
    entityName: text("entity_name").notNull(),
    before: jsonb("before").$type<Record<string, unknown>>(),
    after: jsonb("after").$type<Record<string, unknown>>(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [unique().on(t.organizationId, t.seq), index().on(t.organizationId, t.entityId)],
);

/** Work for later, on a schedule, or again after it failed. Scans have a queue of their own. */
export const job = pgTable(
  "job",
  {
    id: id(),
    /** Empty for work that belongs to Palouse itself, like the daily clean-up. */
    organizationId: uuid("organization_id").references(() => organization.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    /** Ids only. */
    payload: jsonb("payload").$type<Record<string, string>>().notNull().default({}),
    /** The same work is only added once. Random unless whoever adds it says otherwise. */
    key: text("key").notNull().default(sql`gen_random_uuid()::text`),
    status: text("status", { enum: ["queued", "running", "done", "failed"] })
      .notNull()
      .default("queued"),
    runAt: at("run_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** Whoever runs it has until then. After that, another server may take it. */
    leaseUntil: at("lease_until"),
    /** Why the last try failed, in our own words. */
    error: text("error"),
    createdAt: createdAt(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    unique().on(t.organizationId, t.key).nullsNotDistinct(),
    index("job_queue").on(t.runAt).where(sql`status in ('queued', 'running')`),
  ],
);

/** One look at an app's code, or at its live address. Also the queue: a worker takes the oldest one that's waiting. */
export const scan = pgTable(
  "scan",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    /** A check of the address never counts as a scan of the code. */
    kind: text("kind", { enum: ["code", "url", "pull", "outside"] })
      .notNull()
      .default("code"),
    status: text("status", { enum: ["queued", "running", "done", "failed"] })
      .notNull()
      .default("queued"),
    /** What it's doing now, for the person waiting. Only means something while it runs. */
    step: text("step", { enum: SCAN_STEPS }),
    trigger: text("trigger", { enum: SCAN_TRIGGERS }).notNull(),
    requestedBy: text("requested_by"),
    /** The repo it came from, or null when someone uploaded it. An app can be linked to another repo later. */
    repoId: text("repo_id"),
    fullName: text("full_name"),
    branch: text("branch"),
    folder: text("folder").notNull(),
    commit: text("commit"),
    /** GitHub's id for the check on this commit. */
    checkRunId: text("check_run_id"),
    /** The number of the pull request. Its branch is the one that it wants to change. */
    pull: integer("pull"),
    /** SHA-256 of the zip that was uploaded, so that a decision can be tied to exactly that code. */
    uploadHash: text("upload_hash"),
    /** The address that was checked. An app can move to another one later. */
    url: text("url"),
    /** Which of the customer's own scanners sent this, and the SHA-256 of what it sent, so the same file counts once. */
    outsideTool: text("outside_tool"),
    resultsHash: text("results_hash"),
    /** When someone put away what this scanner sent, because it isn't used anymore. */
    droppedAt: at("dropped_at"),
    /** Why it failed, in words for the person looking. */
    error: text("error"),
    notes: jsonb("notes").$type<string[]>().notNull().default([]),
    files: integer("files"),
    vulnerabilityDataAt: at("vulnerability_data_at"),
    /** Open findings by severity once it finished, and how many it opened and resolved. */
    counts: jsonb("counts").$type<ScanCounts>(),
    /** What the AI review said about the whole app. */
    review: jsonb("review").$type<ScanReview>(),
    /** Which policies it checked, and which it couldn't. Null for a scan from before there were checks. */
    standards: jsonb("standards").$type<ScanStandards>(),
    /** Files for coding agents that hold a part Palouse made. Null when nobody looked. */
    agentFiles: jsonb("agent_files").$type<SeenAgentFile[]>(),
    attempts: integer("attempts").notNull().default(0),
    /** Whoever runs it has until then. After that, another worker may take it. */
    leaseUntil: at("lease_until"),
    createdAt: createdAt(),
    startedAt: at("started_at"),
    finishedAt: at("finished_at"),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.appId, t.createdAt),
    // One of each kind at a time for each app, however many people press Scan. Pull requests don't wait for each other.
    uniqueIndex("scan_one_active")
      .on(t.organizationId, t.appId, t.kind, sql`coalesce(${t.pull}, 0)`)
      .where(sql`status in ('queued', 'running')`),
    index("scan_queue").on(t.createdAt).where(sql`status in ('queued', 'running')`),
    uniqueIndex("scan_results_once")
      .on(
        t.organizationId,
        t.appId,
        t.outsideTool,
        t.commit,
        sql`coalesce(${t.pull}, 0)`,
        t.resultsHash,
        t.repoId,
        t.branch,
        t.folder,
      )
      .where(sql`kind = 'outside' and dropped_at is null`),
    check(
      "scan_code",
      sql`(kind <> 'pull' or pull is not null) and (kind in ('pull', 'outside') or pull is null) and (kind not in ('pull', 'outside') or upload_hash is null) and (kind = 'outside') = (outside_tool is not null and results_hash is not null and commit is not null) and case when kind = 'url' then url is not null and upload_hash is null and repo_id is null and full_name is null and branch is null else url is null and (upload_hash is null) = (repo_id is not null and full_name is not null and branch is not null) end`,
    ),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** A pull request into the branch that an app is linked to. Only what's needed to scan it. */
export const pullRequest = pgTable(
  "pull_request",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    number: integer("number").notNull(),
    /** When GitHub last said that it has new code. */
    pushedAt: at("pushed_at").notNull(),
  },
  (t) => [
    unique().on(t.organizationId, t.appId, t.number),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** What a pull request adds, as its scan found it. Insert-only, and apart from the app's own findings. */
export const scanFinding = pgTable(
  "scan_finding",
  {
    organizationId: org(),
    scanId: uuid("scan_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    category: text("category", { enum: ["secrets", "dependencies", "code", "config", "standards"] }).notNull(),
    severity: text("severity", { enum: ["critical", "high", "medium", "low"] }).notNull(),
    confidence: text("confidence", { enum: ["high", "medium", "low"] }).notNull(),
    reach: text("reach", { enum: ["live", "dev"] }),
    title: text("title").notNull(),
    message: text("message").notNull(),
    path: text("path").notNull(),
    line: integer("line"),
    snippet: jsonb("snippet").$type<{ startLine: number; text: string }>(),
    link: text("link"),
    standard: jsonb("standard").$type<StandardRef>(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.scanId, t.fingerprint] }),
    foreignKey({ columns: [t.organizationId, t.scanId], foreignColumns: [scan.organizationId, scan.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** How each tool did in a scan. */
export const scanRun = pgTable(
  "scan_run",
  {
    organizationId: org(),
    scanId: uuid("scan_id").notNull(),
    tool: text("tool").notNull(),
    version: text("version").notNull(),
    ok: boolean("ok").notNull(),
    ms: integer("ms").notNull(),
    error: text("error"),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.scanId, t.tool] }),
    foreignKey({ columns: [t.organizationId, t.scanId], foreignColumns: [scan.organizationId, scan.id] }).onDelete(
      "cascade",
    ),
  ],
);

export const finding = pgTable(
  "finding",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    /** The same problem in the same place, from scan to scan. */
    fingerprint: text("fingerprint").notNull(),
    category: text("category", { enum: ["secrets", "dependencies", "code", "config", "standards"] }).notNull(),
    severity: text("severity", { enum: ["critical", "high", "medium", "low"] }).notNull(),
    confidence: text("confidence", { enum: ["high", "medium", "low"] }).notNull(),
    /** Whether it can affect the app people use. Empty when that isn't known, which counts as yes. */
    reach: text("reach", { enum: ["live", "dev"] }),
    ruleId: text("rule_id").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    path: text("path").notNull(),
    line: integer("line"),
    /** A few lines around it. Secrets are taken out in the scanner, before anything is stored. */
    snippet: jsonb("snippet").$type<{ startLine: number; text: string }>(),
    package: jsonb("package").$type<Omit<Package, "via"> & Partial<Pick<Package, "via">>>(),
    link: text("link"),
    /** The policy it breaks, in the version that the last scan checked. */
    standard: jsonb("standard").$type<StandardRef>(),
    tools: jsonb("tools").$type<string[]>().notNull(),
    /** From the AI review of the last scan that had one. The severity never comes from here. */
    review: jsonb("review").$type<FindingReview>(),
    state: text("state", { enum: ["open", "ruled_out", "resolved", "cleared"] }).notNull(),
    /** What a reviewer said about the AI review ruling it out. Until someone agrees, it still counts in the release rules. */
    decision: text("decision", { enum: ["agreed", "rejected"] }),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    firstSeenAt: at("first_seen_at").notNull(),
    lastSeenAt: at("last_seen_at").notNull(),
    lastScanId: uuid("last_scan_id").notNull(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.appId, t.fingerprint),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.organizationId, t.lastScanId], foreignColumns: [scan.organizationId, scan.id] }),
  ],
);

/** Insert-only for the app role, like the audit log. */
export const findingEvent = pgTable(
  "finding_event",
  {
    id: id(),
    organizationId: org(),
    findingId: uuid("finding_id").notNull(),
    scanId: uuid("scan_id").notNull(),
    type: text("type", {
      enum: ["opened", "resolved", "reopened", "ruled_out", "cleared", "policy_changed", "agreed", "rejected"],
    }).notNull(),
    at: at("at").notNull(),
  },
  (t) => [
    index().on(t.organizationId, t.findingId),
    foreignKey({
      columns: [t.organizationId, t.findingId],
      foreignColumns: [finding.organizationId, finding.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.organizationId, t.scanId], foreignColumns: [scan.organizationId, scan.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** Which release rules an organization uses. Without a row here, it has the ones that Palouse comes with. */
export const policy = pgTable(
  "policy",
  { organizationId: org().primaryKey(), version: integer("version").notNull() },
  (t) => [
    foreignKey({
      columns: [t.organizationId, t.version],
      foreignColumns: [policyVersion.organizationId, policyVersion.version],
    }),
  ],
);

/** Insert-only, so that nobody can change what a past decision was based on. */
export const policyVersion = pgTable(
  "policy_version",
  {
    organizationId: org(),
    version: integer("version").notNull(),
    /** As the admin wrote it. */
    yaml: text("yaml").notNull(),
    rules: jsonb("rules").$type<Policy>().notNull(),
    note: text("note").notNull().default(""),
    publishedBy: text("published_by").notNull(),
    publishedAt: at("published_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.version] })],
);

/** What the release rules said about an app at one moment, with everything needed to work it out again. Insert-only. */
export const policyEvaluation = pgTable(
  "policy_evaluation",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    /** The last scan of the code. Null when there was none of what the app is linked to. */
    scanId: uuid("scan_id"),
    /** What made us look. */
    reason: text("reason", {
      enum: ["scan", "tier", "finding", "pull_request", "approval", "details", "system", "rules"],
    }).notNull(),
    /** Null for the rules that Palouse comes with. */
    policyVersion: integer("policy_version"),
    rules: jsonb("rules").$type<Snapshot>().notNull(),
    facts: jsonb("facts").$type<PolicyFacts>().notNull(),
    outcome: text("outcome", { enum: RELEASE_OUTCOMES }).notNull(),
    checks: jsonb("checks").$type<CheckResult[]>().notNull(),
    at: at("at").notNull(),
  },
  (t) => [
    index().on(t.organizationId, t.appId, t.at),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.organizationId, t.scanId], foreignColumns: [scan.organizationId, scan.id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [t.organizationId, t.policyVersion],
      foreignColumns: [policyVersion.organizationId, policyVersion.version],
    }),
  ],
);

/** Someone asks to release the code that one scan read. */
export const approvalRequest = pgTable(
  "approval_request",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    /** Null for an app with no source, which is approved for its details. */
    scanId: uuid("scan_id"),
    details: jsonb("details").$type<AppDetails>(),
    /** The commit, or the SHA-256 of an upload or of the details. An approval is only ever about this. */
    code: text("code").notNull(),
    /** An approval for a lower tier must not carry over, because a higher one asks for more. */
    riskTier: text("risk_tier", { enum: ["personal", "team", "business-critical"] }).notNull(),
    /** The rules when it was asked. Null for the default ones. */
    policyVersion: integer("policy_version"),
    requestedBy: text("requested_by").notNull(),
    note: text("note").notNull(),
    /** That it's out of date is worked out when it's read, so a new commit can't be missed. */
    state: text("state", { enum: ["waiting", "approved", "declined", "withdrawn"] })
      .notNull()
      .default("waiting"),
    decidedAt: at("decided_at"),
    /** When an approval stops counting. */
    expiresAt: at("expires_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.appId, t.createdAt),
    check("approval_request_about", sql`(scan_id is null) = (details is not null)`),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.organizationId, t.scanId], foreignColumns: [scan.organizationId, scan.id] }).onDelete(
      "cascade",
    ),
  ],
);

/** What each reviewer said. Insert-only. */
export const approvalDecision = pgTable(
  "approval_decision",
  {
    id: id(),
    organizationId: org(),
    requestId: uuid("request_id").notNull(),
    reviewer: text("reviewer").notNull(),
    decision: text("decision", { enum: ["approve", "decline"] }).notNull(),
    note: text("note").notNull(),
    /** They asked for it themselves, which an admin allowed. */
    self: boolean("self").notNull(),
    at: at("at").notNull(),
  },
  (t) => [
    unique().on(t.organizationId, t.requestId, t.reviewer),
    foreignKey({
      name: "approval_decision_request_fk",
      columns: [t.organizationId, t.requestId],
      foreignColumns: [approvalRequest.organizationId, approvalRequest.id],
    }).onDelete("cascade"),
  ],
);

/**
 * Someone asks to accept a finding for a while, or says that it's not a problem, and a reviewer decides. The finding
 * itself stays as the scans left it. Whether an answer still stands is worked out in packages/core/src/standing.ts.
 */
export const waiver = pgTable(
  "waiver",
  {
    id: id(),
    organizationId: org(),
    findingId: uuid("finding_id").notNull(),
    kind: text("kind", { enum: ["accepted", "not_a_problem"] }).notNull(),
    /** How serious it was then. If it gets worse, the answer doesn't count anymore. */
    severity: text("severity", { enum: ["critical", "high", "medium", "low"] }).notNull(),
    reason: text("reason").notNull(),
    /** How long it was asked for. Counts from the decision. */
    days: integer("days"),
    requestedBy: text("requested_by").notNull(),
    state: text("state", { enum: ["waiting", "approved", "declined", "withdrawn", "ended"] })
      .notNull()
      .default("waiting"),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    note: text("note").notNull().default(""),
    /** They asked for it themselves, which an admin allowed. */
    self: boolean("self").notNull().default(false),
    expiresAt: at("expires_at"),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.findingId),
    uniqueIndex("waiver_one_waiting").on(t.organizationId, t.findingId).where(sql`state = 'waiting'`),
    uniqueIndex("waiver_one_approved").on(t.organizationId, t.findingId).where(sql`state = 'approved'`),
    // Accepting a problem without an end isn't possible, whatever the code does.
    check(
      "waiver_ends",
      sql`(kind = 'accepted') = (days is not null) and (kind <> 'accepted' or state <> 'approved' or expires_at is not null)`,
    ),
    foreignKey({
      columns: [t.organizationId, t.findingId],
      foreignColumns: [finding.organizationId, finding.id],
    }).onDelete("cascade"),
  ],
);

/** Something one person should know about. The words are put together when it's shown. */
export const notification = pgTable(
  "notification",
  {
    id: id(),
    organizationId: org(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    type: text("type", {
      enum: [
        "scan_done",
        "scan_failed",
        "app_assigned",
        "app_review_soon",
        "app_review_due",
        "app_review_late",
        "apps_need_owner",
        "member_joined",
        "role_changed",
        "join_requested",
        "request_received",
        "request_answered",
        "request_asked",
        "request_accepted",
        "request_declined",
        "submission_received",
        "submission_approved",
        "submission_declined",
        "ai_request_received",
        "ai_request_comment",
        "ai_request_changes",
        "ai_request_approved",
        "ai_request_rejected",
        "connection_removed",
        "release_requested",
        "release_approved",
        "release_declined",
        "waiver_requested",
        "waiver_approved",
        "waiver_declined",
        "system_approval_needed",
        "system_approval_requested",
        "system_approval_approved",
        "system_approval_declined",
        "system_approval_withdrawn",
        "standard_proposed",
        "standard_published",
        "standard_declined",
      ],
    }).notNull(),
    appId: uuid("app_id"),
    scanId: uuid("scan_id"),
    requestId: uuid("request_id"),
    useCaseId: uuid("use_case_id"),
    artifactId: uuid("artifact_id"),
    aiRequestId: uuid("ai_request_id"),
    approvalId: uuid("approval_id"),
    findingId: uuid("finding_id"),
    systemApprovalId: uuid("system_approval_id"),
    standardProposalId: uuid("standard_proposal_id"),
    /** Who joined or asked to, the new role, the GitHub account, the system that needs approval, or the policy. */
    detail: text("detail"),
    readAt: at("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.organizationId, t.userId, t.createdAt),
    foreignKey({
      columns: [t.organizationId, t.approvalId],
      foreignColumns: [approvalRequest.organizationId, approvalRequest.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.findingId],
      foreignColumns: [finding.organizationId, finding.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.systemApprovalId],
      foreignColumns: [systemApproval.organizationId, systemApproval.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.standardProposalId],
      foreignColumns: [standardProposal.organizationId, standardProposal.id],
    }).onDelete("cascade"),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.organizationId, t.scanId], foreignColumns: [scan.organizationId, scan.id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [t.organizationId, t.requestId],
      foreignColumns: [appRequest.organizationId, appRequest.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.useCaseId],
      foreignColumns: [useCase.organizationId, useCase.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.artifactId],
      foreignColumns: [artifact.organizationId, artifact.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.aiRequestId],
      foreignColumns: [aiRequest.organizationId, aiRequest.id],
    }).onDelete("cascade"),
  ],
);

/** Someone asking for an app before it's built. Accepting one never approves a release. */
export const appRequest = pgTable(
  "app_request",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    purpose: text("purpose").notNull(),
    audience: text("audience").notNull(),
    ownerId: uuid("owner_id"),
    /** What they expect it to need. These become systems when the app is added. */
    systems: jsonb("systems").$type<AppSystemInput[]>().notNull().default([]),
    ticketUrl: text("ticket_url"),
    status: text("status", { enum: ["waiting", "asked", "accepted", "declined"] }).notNull(),
    riskTier: text("risk_tier", { enum: ["personal", "team", "business-critical"] }),
    requestedBy: text("requested_by").notNull(),
    appId: uuid("app_id"),
    /** Goes up with every change. */
    version: integer("version").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.appId),
    index().on(t.organizationId, t.requestedBy),
    foreignKey({ columns: [t.organizationId, t.ownerId], foreignColumns: [person.organizationId, person.id] }),
    foreignKey({ columns: [t.organizationId, t.appId], foreignColumns: [app.organizationId, app.id] }),
  ],
);

/** What happened to a request, with what people wrote. Rows are only ever added. */
export const appRequestEvent = pgTable(
  "app_request_event",
  {
    id: id(),
    organizationId: org(),
    requestId: uuid("request_id").notNull(),
    version: integer("version").notNull(),
    type: text("type", {
      enum: ["requested", "changed", "asked", "answered", "accepted", "declined", "added"],
    }).notNull(),
    userId: text("user_id").notNull(),
    note: text("note").notNull().default(""),
    riskTier: text("risk_tier", { enum: ["personal", "team", "business-critical"] }),
    /** They decided on their own request. */
    own: boolean("own").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.requestId, t.version),
    foreignKey({
      columns: [t.organizationId, t.requestId],
      foreignColumns: [appRequest.organizationId, appRequest.id],
    }).onDelete("cascade"),
  ],
);

/** How apps should be built here, for people and their coding agents. The spec calls these building standards. */
export const standard = pgTable(
  "standard",
  {
    id: id(),
    organizationId: org(),
    /** The live one, in standard_version. */
    version: integer("version").notNull(),
    createdAt: createdAt(),
    /** Its versions stay, because findings and suggestions point to them. */
    deletedAt: at("deleted_at"),
  },
  (t) => [unique().on(t.organizationId, t.id)],
);

/** What a standard said, and since when. Insert-only. */
export const standardVersion = pgTable(
  "standard_version",
  {
    organizationId: org(),
    standardId: uuid("standard_id").notNull(),
    version: integer("version").notNull(),
    /** Read it with `standardContent`, which fills in what an older one doesn't have. */
    content: jsonb("content").$type<StandardContent>().notNull(),
    note: text("note").notNull().default(""),
    proposalId: uuid("proposal_id"),
    /** Empty for the ones from before there were versions. */
    publishedBy: text("published_by"),
    publishedAt: at("published_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.standardId, t.version] }),
    foreignKey({
      columns: [t.organizationId, t.standardId],
      foreignColumns: [standard.organizationId, standard.id],
    }).onDelete("cascade"),
  ],
);

/** A change that someone suggested. It has no effect until an admin publishes it, and is untrusted text until then. */
export const standardProposal = pgTable(
  "standard_proposal",
  {
    id: id(),
    organizationId: org(),
    /** Empty for a new one, until it's published. */
    standardId: uuid("standard_id"),
    basedOn: integer("based_on"),
    content: jsonb("content").$type<StandardContent>().notNull(),
    reason: text("reason").notNull(),
    proposedBy: text("proposed_by").notNull(),
    /** The name of the agent or token that sent it for them. */
    agent: text("agent"),
    state: text("state", { enum: PROPOSAL_STATES }).notNull().default("waiting"),
    decidedBy: text("decided_by"),
    decidedAt: at("decided_at"),
    decisionNote: text("decision_note").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    index().on(t.organizationId, t.state),
    foreignKey({
      columns: [t.organizationId, t.standardId],
      foreignColumns: [standard.organizationId, standard.id],
    }).onDelete("cascade"),
  ],
);

/**
 * For the people at Studio Palouse who run the hosted version. Only the admin portal's login can reach this schema.
 * It also has its own copies of the sign-in tables above, made in the migration that creates it, so a customer
 * account can never open the portal. Change those in the same migration as the originals. staff.test.ts compares them.
 */
export const staff = pgSchema("staff");
/** What staff changed, for whom and why. Insert-only, like the audit log. */
export const staffAction = staff.table(
  "action",
  {
    id: id(),
    at: at("at").notNull().defaultNow(),
    staffId: text("staff_id").notNull(),
    staffName: text("staff_name").notNull(),
    action: text("action").notNull(),
    /** Not a foreign key, so that the record outlives the organization. */
    organizationId: uuid("organization_id"),
    /** The organization or person it was done to. */
    target: text("target").notNull(),
    reason: text("reason").notNull().default(""),
  },
  (t) => [index().on(t.at), index().on(t.organizationId, t.at)],
);
