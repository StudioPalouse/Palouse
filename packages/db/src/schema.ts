import type { Detected } from "@palouse/schemas";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  boolean,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow();

// Sign-in tables, owned by Better Auth. Not tied to one organization.
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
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
  (t) => [index().on(t.at)],
);

export const organization = pgTable("organization", {
  id: id(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  createdAt: createdAt(),
});

// Tenant tables. Each one has organization_id and row-level security (see the
// row-level security migration), and foreign keys between them include
// organization_id so a row can't point at another tenant's row.
const org = () =>
  uuid("organization_id")
    .notNull()
    .references((): AnyPgColumn => organization.id, { onDelete: "cascade" });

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

export const invitation = pgTable(
  "invitation",
  {
    id: id(),
    organizationId: org(),
    email: text("email").notNull(),
    role: text("role", { enum: ["admin", "reviewer", "member"] }).notNull(),
    status: text("status", { enum: ["pending", "accepted", "revoked"] })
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
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.id), unique().on(t.organizationId, t.name)],
);

export const person = pgTable(
  "person",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    email: text("email"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.id), unique().on(t.organizationId, t.email)],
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
 * A system that apps connect to, such as NetSuite. Palouse keeps only its name:
 * vendor, contract and support details stay in the customer's own system list.
 */
export const system = pgTable(
  "system",
  {
    id: id(),
    organizationId: org(),
    name: text("name").notNull(),
    /** The name without case, spaces or punctuation, so "Net Suite" and "NetSuite" are one system. */
    nameKey: text("name_key").notNull(),
    externalRefs: jsonb("external_refs").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.id), unique().on(t.organizationId, t.nameKey)],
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
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.organizationId, t.provider, t.installationId)],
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
  { appId: uuid("app_id").notNull(), organizationId: org(), ...repoColumns(), readAt: at("read_at").notNull() },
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
    actorName: text("actor_name").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    entityName: text("entity_name").notNull(),
    before: jsonb("before").$type<Record<string, unknown>>(),
    after: jsonb("after").$type<Record<string, unknown>>(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [unique().on(t.organizationId, t.seq), index().on(t.organizationId, t.entityId)],
);
