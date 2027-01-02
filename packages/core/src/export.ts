import { schema } from "@palouse/db";
import {
  amountText,
  COST_PERIOD_LABEL,
  CRITICALITY_LABEL,
  DATASET_COLUMNS,
  type Dataset,
  LIFECYCLE_LABEL,
  type Module,
  OWNER_LABEL,
  type PersonAccess,
  RISK_LEVEL_LABEL,
  SYSTEM_STATUS_LABEL,
  type SystemKind,
  toCsv,
} from "@palouse/schemas";
import { eq } from "drizzle-orm";
import { loadTools } from "./ai-tools.ts";
import { type Context, inTenant, requireAnyModule, requireModule } from "./context.ts";
import { listPeople } from "./directory.ts";
import { listSystems } from "./systems.ts";
import { listVendors } from "./vendors.ts";

const { person } = schema;
type Values = Record<string, string | number | null | undefined>;

export const KIND_LABEL: Record<SystemKind, string> = { system: "System", service: "Service" };
const ACCESS_LABEL: Record<PersonAccess, string> = {
  member: "Can sign in",
  invited: "Invited",
  left: "Has left",
  none: "Can't sign in",
};

/** Semicolons sit between owners in one cell, and an address goes in angle brackets, so a name can't have either. */
export const inOwnerCell = (name: string) => name.replaceAll(";", ",").replaceAll("<", "(").replaceAll(">", ")");

/** The same lists that the pages show, so nobody gets more from a file than they could already open. */
const LISTS: Record<Dataset, (ctx: Context) => Promise<Values[]>> = {
  systems: async (ctx) => {
    const people = await inTenant(ctx, (tx) =>
      tx
        .select({ id: person.id, email: person.email })
        .from(person)
        .where(eq(person.organizationId, ctx.organizationId)),
    );
    const emails = new Map(people.map((p) => [p.id, p.email]));
    return (await listSystems(ctx)).flatMap(({ name, details: d }) => {
      if (!d) return [];
      const cost = d.contract?.cost;
      const owners = d.owners.map((o) => {
        const email = emails.get(o.personId);
        return `${inOwnerCell(o.name)}${email ? ` <${email}>` : ""} (${OWNER_LABEL[o.kind]})`;
      });
      return {
        name,
        kind: KIND_LABEL[d.kind],
        vendorName: d.vendorName,
        category: d.category,
        description: d.description,
        url: d.url,
        statusPageUrl: d.statusPageUrl,
        lifecycle: LIFECYCLE_LABEL[d.lifecycle],
        criticality: CRITICALITY_LABEL[d.criticality],
        isPlatform: d.isPlatform ? "Yes" : "No",
        owners: owners.join("; "),
        renewalDate: d.renewalDate,
        noticeDays: d.noticeDays,
        // Blank for people who can't see them.
        cost: cost && amountText(cost),
        currency: cost?.currency,
        costPeriod: cost && COST_PERIOD_LABEL[cost.period],
        seats: d.contract?.seats,
        contractUrl: d.contract?.url,
        problem: d.problem ? `${SYSTEM_STATUS_LABEL[d.problem.status]}: ${d.problem.message}` : null,
      };
    });
  },
  people: async (ctx) =>
    (await listPeople(ctx)).map((p) => ({
      name: p.name,
      email: p.email,
      title: p.title,
      team: p.team?.name,
      access: ACCESS_LABEL[p.access],
    })),
  vendors: listVendors,
  "ai-inventory": async (ctx) =>
    (await inTenant(ctx, (tx) => loadTools(tx, ctx))).map(({ tool, profile }) => ({
      name: tool.name,
      vendor: tool.vendorName,
      riskLevel: RISK_LEVEL_LABEL[tool.riskLevel],
      reviewDue: tool.reviewDue,
      expectedUsers: profile.expectedUsers,
      conditions: profile.conditions,
      notes: profile.notes,
      activeUsers: tool.usage?.activeUsers,
      licensedSeats: tool.usage?.licensedSeats,
      usageDay: tool.usage?.day,
      adoption: tool.adoption === null ? null : `${Math.round(tool.adoption * 100)}%`,
    })),
};
/** The part of Palouse that each list belongs to. */
/** Null for what comes with any module. */
const DATASET_MODULE: Record<Dataset, Module | null> = {
  systems: "systems",
  people: null,
  vendors: "vendors",
  "ai-inventory": "ai",
};

export function requireDataset(ctx: Context, dataset: Dataset) {
  const module = DATASET_MODULE[dataset];
  if (module) requireModule(ctx, module);
  else requireAnyModule(ctx);
}

export async function exportCsv(ctx: Context, dataset: Dataset): Promise<string> {
  requireDataset(ctx, dataset);
  const columns = DATASET_COLUMNS[dataset];
  const rows = await LISTS[dataset](ctx);
  return toCsv([columns.map((c) => c.header), ...rows.map((row) => columns.map((c) => row[c.key]))]);
}

/** Only the headings that an import reads. */
export function templateCsv(ctx: Context, dataset: Dataset): string {
  requireDataset(ctx, dataset);
  return toCsv([DATASET_COLUMNS[dataset].filter((c) => !c.exportOnly).map((c) => c.header)]);
}
