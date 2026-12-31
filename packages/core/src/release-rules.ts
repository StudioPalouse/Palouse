import { schema, type Tx } from "@palouse/db";
import {
  DEFAULT_POLICY,
  DEFAULT_POLICY_YAML,
  evaluate,
  inWords,
  type Policy,
  PolicyError,
  parsePolicy,
  policySchema,
  snapshotOf,
} from "@palouse/policy";
import {
  checkLabel,
  failText,
  type PolicyVersionRef,
  type PolicyView,
  type PublishRulesInput,
  type RulesPreview,
} from "@palouse/schemas";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { audit } from "./audit.ts";
import { type Context, inTenant, requireRole } from "./context.ts";
import { AppError, notFound } from "./errors.ts";
import { currentRules, recordReleases, releasesByApp } from "./release.ts";
import { refuseSecrets } from "./secrets.ts";

const { app, appSource, policy, policyVersion, user } = schema;
type Published = typeof policyVersion.$inferSelect;

async function view(tx: Tx, row: Published | null): Promise<PolicyView> {
  // The ones stored may be older than the newest setting. This fills in what was left out.
  const rules = row ? policySchema.parse(row.rules) : DEFAULT_POLICY;
  const [by] = row ? await tx.select({ name: user.name }).from(user).where(eq(user.id, row.publishedBy)) : [];
  return {
    version: row?.version ?? null,
    name: rules.name,
    yaml: row?.yaml ?? DEFAULT_POLICY_YAML,
    note: row?.note ?? "",
    publishedBy: by?.name ?? null,
    publishedAt: row?.publishedAt.toISOString() ?? null,
    words: inWords(rules),
  };
}

/** The rules that count now. */
export const getPolicy = (ctx: Context): Promise<PolicyView> =>
  inTenant(ctx, async (tx) => view(tx, await currentRules(tx, ctx.organizationId)));

/** Newest first. The rules that Palouse comes with aren't in it. */
export const listPolicyVersions = (ctx: Context): Promise<PolicyVersionRef[]> =>
  inTenant(ctx, async (tx) => {
    const rows = await tx
      .select({
        version: policyVersion.version,
        note: policyVersion.note,
        publishedAt: policyVersion.publishedAt,
        publishedBy: user.name,
      })
      .from(policyVersion)
      .leftJoin(user, eq(user.id, policyVersion.publishedBy))
      .where(eq(policyVersion.organizationId, ctx.organizationId))
      .orderBy(desc(policyVersion.version))
      .limit(200);
    return rows.map((r) => ({ ...r, publishedAt: r.publishedAt.toISOString() }));
  });

/** One version. 0 is the rules that Palouse comes with. */
export const getPolicyVersion = (ctx: Context, version: number): Promise<PolicyView> =>
  inTenant(ctx, async (tx) => {
    if (version === 0) return view(tx, null);
    const [row] = await tx
      .select()
      .from(policyVersion)
      .where(and(eq(policyVersion.organizationId, ctx.organizationId), eq(policyVersion.version, version)));
    if (!row) throw notFound("Version");
    return view(tx, row);
  });

const activeApps = (tx: Tx, organizationId: string) =>
  tx
    .select({ id: app.id, name: app.name, riskTier: app.riskTier, source: appSource })
    .from(app)
    .leftJoin(appSource, and(eq(appSource.organizationId, app.organizationId), eq(appSource.appId, app.id)))
    .where(and(eq(app.organizationId, organizationId), isNull(app.retiredAt)))
    .orderBy(asc(app.name), asc(app.id));

/** What a draft would do to every active app, worked out the same way as the real thing. Changes nothing. */
export function previewPolicy(ctx: Context, yaml: string): Promise<RulesPreview> {
  requireRole(ctx, "admin");
  let draft: Policy;
  try {
    draft = parsePolicy(yaml);
  } catch (error) {
    if (error instanceof PolicyError) return Promise.resolve({ valid: false, problems: error.problems });
    throw error;
  }
  // The database refuses a change here, so a preview can't leave anything behind.
  return inTenant({ ...ctx, readOnly: true }, async (tx) => {
    const apps = await activeApps(tx, ctx.organizationId);
    const releaseOf = await releasesByApp(tx, ctx.organizationId, apps);
    const all = apps.map(({ id, name, riskTier }) => {
      const { facts, release } = releaseOf(id);
      const next = evaluate(snapshotOf(draft, riskTier), facts);
      return {
        app: { id, name },
        riskTier,
        from: release.outcome,
        to: next.outcome,
        because: next.checks
          .filter((c) => c.result === "block")
          .map((c) => (c.findings ? checkLabel(c.check) : failText(c))),
      };
    });
    const changes = all.filter((a) => a.from !== a.to);
    const unjudged = all.filter((a) => a.from === a.to && a.to === "unknown").map((a) => a.app);
    return {
      valid: true,
      words: inWords(draft),
      changes,
      unjudged,
      same: all.length - changes.length - unjudged.length,
    };
  });
}

/** Makes a draft count for every app. An older version goes live the same way, as a new one. */
export function publishPolicy(ctx: Context, { yaml, note, basedOn }: PublishRulesInput): Promise<PolicyView> {
  requireRole(ctx, "admin");
  if (ctx.token) throw new AppError(403, "A person has to publish release rules in Palouse");
  refuseSecrets(yaml, note);
  let rules: Policy;
  try {
    rules = parsePolicy(yaml);
  } catch (error) {
    if (error instanceof PolicyError) throw new AppError(400, error.message);
    throw error;
  }
  const { organizationId } = ctx;
  return inTenant(ctx, async (tx) => {
    // Nothing is there to lock before the first version.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`policy:${organizationId}`}, 0))`);
    const live = await currentRules(tx, organizationId);
    if ((live?.version ?? null) !== basedOn) {
      throw new AppError(
        409,
        "Someone else published release rules while you were editing. Compare yours with those first.",
      );
    }
    if ((live?.yaml ?? DEFAULT_POLICY_YAML) === yaml) throw new AppError(409, "These are already the live rules");
    const [row] = await tx
      .insert(policyVersion)
      .values({
        ...{ organizationId, yaml, rules, note },
        version: (live?.version ?? 0) + 1,
        publishedBy: ctx.user.id,
        publishedAt: new Date(),
      })
      .returning();
    if (!row) throw new Error("The rules weren't stored");
    const { version } = row;
    await tx
      .insert(policy)
      .values({ organizationId, version })
      .onConflictDoUpdate({ target: policy.organizationId, set: { version } });
    await recordReleases(
      tx,
      organizationId,
      (await activeApps(tx, organizationId)).map((a) => a.id),
      "rules",
    );
    await audit(tx, ctx, {
      action: "policy.published",
      entity: { type: "policy", id: organizationId, name: rules.name },
      before: { version: live?.version ?? null },
      after: { version },
    });
    return view(tx, row);
  });
}
