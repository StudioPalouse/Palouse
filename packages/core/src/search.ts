import { schema } from "@palouse/db";
import {
  AI_REQUEST_STATUS_LABEL,
  ARTIFACT_TYPE_LABEL,
  INCIDENT_STATUS_LABEL,
  moduleOn,
  SEARCH_MIN,
  type SearchHit,
  systemKey,
} from "@palouse/schemas";
import { and, asc, desc, eq, ilike, isNull, or } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { seenAiRequests } from "./ai-access.ts";
import { type Context, inTenant, requireAnyModule } from "./context.ts";
import { visible as visibleRequests } from "./requests.ts";
import { mostUrgent } from "./scans.ts";
import { isOpen } from "./standing.ts";
import { seenArtifacts, seenIncidents, seenUseCases } from "./submission-access.ts";
import { listedSystems } from "./system-access.ts";
import { ownerJoin, visibleTo } from "./visible.ts";

const { aiRequest, app, appRequest, artifact, finding, incident, person, system, team, useCase, vendor } = schema;
/** Of each kind. */
const LIMIT = 10;
const DETAIL_MAX = 140;

/** Looks through everything this person may open, and nothing else. */
export async function search(ctx: Context, q: string): Promise<SearchHit[]> {
  requireAnyModule(ctx);
  if (q.length < SEARCH_MIN) return [];
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const has = (...columns: AnyPgColumn[]) => or(...columns.map((c) => ilike(c, pattern)));
  const key = systemKey(q);
  const org = ctx.organizationId;
  return inTenant(ctx, async (tx) => {
    const apps = await tx
      .select({ id: app.id, name: app.name, detail: app.description })
      .from(app)
      .where(and(eq(app.organizationId, org), has(app.name, app.description)))
      .orderBy(asc(app.name))
      .limit(LIMIT);
    const systems = await tx
      .select({
        type: system.kind,
        id: system.id,
        name: system.name,
        vendor: system.vendorName,
        category: system.category,
      })
      .from(system)
      .where(
        and(
          listedSystems(ctx),
          or(
            has(system.name, system.vendorName, system.category, system.description),
            // "net suite" finds NetSuite.
            key ? ilike(system.nameKey, `%${key}%`) : undefined,
          ),
        ),
      )
      .orderBy(asc(system.name))
      .limit(LIMIT);
    const vendors = moduleOn(ctx.modules, "vendors")
      ? await tx
          .select({ id: vendor.id, name: vendor.name, detail: vendor.contactName })
          .from(vendor)
          .where(and(eq(vendor.organizationId, org), has(vendor.name, vendor.contactName, vendor.notes)))
          .orderBy(asc(vendor.name))
          .limit(LIMIT)
      : [];
    // Each of these finds nothing while its module is off.
    const useCases = await tx
      .select({ id: useCase.id, name: useCase.title, detail: useCase.description })
      .from(useCase)
      .where(and(seenUseCases(ctx), has(useCase.title, useCase.description, useCase.businessValue)))
      .orderBy(asc(useCase.title))
      .limit(LIMIT);
    const artifacts = await tx
      .select({ id: artifact.id, name: artifact.name, kind: artifact.type, on: system.name })
      .from(artifact)
      .innerJoin(system, and(eq(system.organizationId, artifact.organizationId), eq(system.id, artifact.systemId)))
      .where(and(seenArtifacts(tx, ctx), has(artifact.name, artifact.description, artifact.externalId)))
      .orderBy(asc(artifact.name))
      .limit(LIMIT);
    const incidents = await tx
      .select({ id: incident.id, name: incident.title, status: incident.status, references: incident.references })
      .from(incident)
      .where(and(seenIncidents(ctx), has(incident.title, incident.description, incident.references)))
      .orderBy(desc(incident.createdAt))
      .limit(LIMIT);
    // Open to tokens, unlike requests for apps, because everyone can read all of them.
    const aiRequests = await tx
      .select({ id: aiRequest.id, name: aiRequest.title, status: aiRequest.status, vendor: aiRequest.vendor })
      .from(aiRequest)
      .where(and(seenAiRequests(ctx), has(aiRequest.title, aiRequest.vendor, aiRequest.capability)))
      .orderBy(desc(aiRequest.createdAt))
      .limit(LIMIT);
    const people = await tx
      .select({ id: person.id, name: person.name, title: person.title, email: person.email })
      .from(person)
      .where(and(eq(person.organizationId, org), has(person.name, person.email, person.title)))
      .orderBy(asc(person.name))
      .limit(LIMIT);
    const teams = await tx
      .select({ id: team.id, name: team.name, detail: team.description })
      .from(team)
      .where(and(eq(team.organizationId, org), has(team.name, team.description)))
      .orderBy(asc(team.name))
      .limit(LIMIT);
    // Requests are closed to tokens, so a search can't be a way around that.
    const requests = ctx.token
      ? []
      : await tx
          .select({ id: appRequest.id, name: appRequest.name, detail: appRequest.purpose })
          .from(appRequest)
          .where(and(visibleRequests(ctx), has(appRequest.name, appRequest.purpose)))
          .orderBy(asc(appRequest.name))
          .limit(LIMIT);
    const findings = await tx
      .select({ id: finding.id, name: finding.title, app: app.name, path: finding.path })
      .from(finding)
      .innerJoin(app, and(eq(app.organizationId, finding.organizationId), eq(app.id, finding.appId)))
      .leftJoin(person, ownerJoin)
      .where(
        and(
          eq(finding.organizationId, org),
          isOpen,
          isNull(app.retiredAt),
          visibleTo(ctx),
          has(finding.title, finding.path),
        ),
      )
      .orderBy(...mostUrgent, asc(finding.id))
      .limit(LIMIT);
    const hits: SearchHit[] = [
      ...apps.map((r) => ({ type: "app" as const, ...r })),
      ...systems.map(({ vendor: by, category, ...r }) => ({
        ...r,
        detail: [by, category].filter(Boolean).join(", "),
      })),
      ...vendors.map((r) => ({ type: "vendor" as const, ...r, detail: r.detail ?? "" })),
      ...useCases.map((r) => ({ type: "use_case" as const, ...r })),
      ...artifacts.map(({ kind, on, ...r }) => ({
        type: "artifact" as const,
        ...r,
        detail: `${ARTIFACT_TYPE_LABEL[kind]}, ${on}`,
      })),
      ...incidents.map(({ status, references, ...r }) => ({
        type: "incident" as const,
        ...r,
        detail: [INCIDENT_STATUS_LABEL[status], references].filter(Boolean).join(", "),
      })),
      ...aiRequests.map(({ status, vendor: by, ...r }) => ({
        type: "ai_request" as const,
        ...r,
        detail: [AI_REQUEST_STATUS_LABEL[status], by].filter(Boolean).join(", "),
      })),
      ...people.map(({ title, email, ...r }) => ({ type: "person" as const, ...r, detail: title ?? email ?? "" })),
      ...teams.map((r) => ({ type: "team" as const, ...r })),
      ...requests.map((r) => ({ type: "request" as const, ...r })),
      ...findings.map(({ app: name, path, ...r }) => ({
        type: "finding" as const,
        ...r,
        detail: [name, path].filter(Boolean).join(", "),
      })),
    ];
    return hits.map((h) => ({ ...h, detail: h.detail.slice(0, DETAIL_MAX) }));
  });
}
