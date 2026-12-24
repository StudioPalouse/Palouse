import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  bigint,
  boolean,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);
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

export const appDataSource = pgTable(
  "app_data_source",
  {
    id: id(),
    organizationId: org(),
    appId: uuid("app_id").notNull(),
    name: text("name").notNull(),
    classification: text("classification", { enum: ["public", "internal", "confidential", "regulated"] }).notNull(),
    origin: text("origin", { enum: ["declared", "detected"] })
      .notNull()
      .default("declared"),
  },
  (t) => [
    index().on(t.organizationId, t.appId),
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
