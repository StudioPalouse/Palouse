import { schema, type Tx } from "@palouse/db";
import {
  aiProfileInput,
  amountText,
  COST_PERIOD_LABEL,
  COST_PERIODS,
  type Cost,
  CRITICALITIES,
  CRITICALITY_LABEL,
  CURRENCIES,
  createPersonInput,
  createSystemInput,
  createTeamInput,
  createVendorInput,
  DATASET_COLUMNS,
  type Dataset,
  IMPORT_MAX_ROWS,
  type ImportResult,
  LIFECYCLE_LABEL,
  LIFECYCLES,
  moduleOn,
  OWNER_KINDS,
  OWNER_LABEL,
  type OwnerKind,
  parseAmount,
  parseCsv,
  RISK_LEVEL_LABEL,
  RISK_LEVELS,
  SYSTEM_KINDS,
  systemKey,
  unguarded,
  vendorKey,
} from "@palouse/schemas";
import { asc, eq } from "drizzle-orm";
import { writeProfile } from "./ai-tools.ts";
import { auditAll, type Entry } from "./audit.ts";
import { type Context, inTenant, requireModule, requireRole } from "./context.ts";
import { addPerson, addTeam, changePerson, type PersonRow, type TeamRow } from "./directory.ts";
import { AppError } from "./errors.ts";
import { DATASET_MODULE, inOwnerCell, KIND_LABEL } from "./export.ts";
import { addOwner, addSystem, costOf, holdSystems, type SystemRow, updateDetails } from "./systems.ts";
import { addVendor, changeVendor } from "./vendors.ts";

const { aiProfile, person, systemOwner, team, vendor } = schema;

type Cells = Partial<Record<string, string>>;
/** What a row did, with the keys of the columns that changed something. */
type Outcome = { action: "create" | "update" | "unchanged"; changed: string[] };
/** Reads what's there once, then takes one row at a time. Throws an AppError for a row with a problem. */
type Importer = (tx: Tx, ctx: Context) => Promise<(cells: Cells) => Promise<Outcome>>;

const bad = (message: string) => new AppError(400, message);
const short = (text: string) => (text.length > 60 ? `${text.slice(0, 60)}...` : text);
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Takes the word that's saved or the one people see, in capitals or not. */
function oneOf<T extends string>(header: string, cell: string, values: readonly T[], labels: Record<T, string>): T {
  const found = values.find((v) => plain(v) === plain(cell) || plain(labels[v]) === plain(cell));
  if (!found) throw bad(`${header}: "${short(cell)}" isn't one of ${values.map((v) => labels[v]).join(", ")}`);
  return found;
}
function yesOrNo(header: string, cell: string): boolean {
  if (["yes", "y", "true", "1"].includes(plain(cell))) return true;
  if (["no", "n", "false", "0"].includes(plain(cell))) return false;
  throw bad(`${header}: use Yes or No`);
}

/** Spreadsheets write it as 1,200. */
function wholeNumber(header: string, cell: string): number {
  const digits = cell.replace(/^\d{1,3}(,\d{3})+$/, (n) => n.replaceAll(",", ""));
  if (!/^\d+$/.test(digits)) throw bad(`${header}: Enter a whole number`);
  return Number(digits);
}
/** A cell that's blank keeps what's there now, so a file can correct only the currency. */
function costFrom(cells: Cells, now: Cost | null): Cost | undefined {
  if (!cells.cost && !cells.currency && !cells.costPeriod) return undefined;
  const amount = cells.cost ?? (now && amountText(now));
  const currency = cells.currency?.toUpperCase() ?? now?.currency;
  const period = cells.costPeriod
    ? oneOf("Cost period", cells.costPeriod, COST_PERIODS, COST_PERIOD_LABEL)
    : now?.period;
  if (!amount || !currency || !period) throw bad("Fill in Cost, Currency and Cost period together");
  if (!CURRENCIES.includes(currency)) throw bad(`Currency: "${short(currency)}" isn't a currency code such as USD`);
  const parsed = parseAmount(amount, currency);
  if (parsed === null) throw bad(`Cost: "${short(amount)}" isn't an amount in ${currency}, such as 1200`);
  return { amount: parsed, currency, period };
}

type Reader<T> = {
  safeParse: (
    value: unknown,
  ) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
};
/** The same rules as the forms. Says which column is wrong. */
function read<T>(dataset: Dataset, schema: Reader<T>, value: Record<string, unknown>): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const problems = result.error.issues.map(({ path, message }) => {
    const column = DATASET_COLUMNS[dataset].find((c) => c.key === path[0]);
    return column ? `${column.header}: ${message}` : message;
  });
  throw bad([...new Set(problems)].join(". "));
}
/** Only the columns that this row fills in. A blank cell leaves what's there alone. */
const filled = (cells: Cells, ...keys: string[]) =>
  Object.fromEntries(keys.flatMap((key) => (cells[key] === undefined ? [] : [[key, cells[key]]])));

type OwnerRef = {
  name: string;
  email: string | null;
  kind: OwnerKind;
  /** Only an address, with no name beside it. */
  bare: string | null;
};
/** "Jane Doe <jane@example.com> (Business owner); sam@example.com". Someone with no kind is a technical owner. */
function parseOwners(cell: string): OwnerRef[] {
  return cell
    .split(/[;\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      let rest = entry;
      /** Takes off what's between the marks at the end, if there is something. */
      const ending = (open: string, close: string) => {
        const start = rest.endsWith(close) ? rest.lastIndexOf(open) : -1;
        if (start < 0) return null;
        const inside = rest.slice(start + 1, -1).trim();
        rest = rest.slice(0, start).trim();
        return inside;
      };
      const kind = ending("(", ")");
      const beside = ending("<", ">");
      const bare = !beside && rest.indexOf("@") > 0 && !rest.includes(" ") ? rest : null;
      const email = beside || bare;
      const who = createPersonInput.safeParse({ name: bare ? bare.split("@")[0] : rest, email });
      if (!who.success) {
        const wrong = who.error.issues[0]?.path[0] === "email" ? "has an address that isn't right" : "has no name";
        throw bad(`Owners: "${short(entry)}" ${wrong}`);
      }
      return {
        name: who.data.name,
        email: who.data.email ?? null,
        kind: kind ? ownerKind(kind) : "technical",
        bare,
      };
    });
}
const ownerKind = (cell: string) => {
  // "Business" is enough, and so is "Administrator".
  const said = plain(cell).replace(/^administrator$/, "admin");
  const known = OWNER_KINDS.find((k) => plain(k) === said || `${plain(k)}owner` === said);
  return known ?? oneOf("Owners", cell, OWNER_KINDS, OWNER_LABEL);
};

const nameKey = (name: string) => inOwnerCell(name).toLowerCase();
/** Everyone who's listed, held until the import is over. */
async function holdPeople(tx: Tx, ctx: Context) {
  const rows = await tx
    .select()
    .from(person)
    .where(eq(person.organizationId, ctx.organizationId))
    .orderBy(asc(person.id))
    .for("update");
  const all = new Map(rows.map((p) => [p.id, p]));
  const byEmail = new Map(rows.flatMap((p) => (p.email ? [[p.email.toLowerCase(), p.id]] : [])));
  const byName = Map.groupBy(rows, (p) => nameKey(p.name));
  const ids = new Map([...byName].map(([key, people]) => [key, new Set(people.map((p) => p.id))]));
  const listed = (found: Iterable<string>) => [...found].flatMap((id) => all.get(id) ?? []);
  return {
    save(row: PersonRow) {
      const before = all.get(row.id);
      if (before) ids.get(nameKey(before.name))?.delete(row.id);
      all.set(row.id, row);
      if (row.email) byEmail.set(row.email.toLowerCase(), row.id);
      const key = nameKey(row.name);
      ids.set(key, (ids.get(key) ?? new Set()).add(row.id));
    },
    withEmail: (email: string) => listed([byEmail.get(email) ?? ""])[0],
    named: (name: string) => listed(ids.get(nameKey(name)) ?? []),
  };
}

const costNow = (row: SystemRow | undefined) => (row ? costOf(row) : null);
const systems: Importer = async (tx, ctx) => {
  const known = new Map((await holdSystems(tx, ctx)).map((s) => [s.nameKey, s]));
  const people = await holdPeople(tx, ctx);
  const owns = (systemId: string, personId: string, kind: OwnerKind) => `${systemId} ${personId} ${kind}`;
  const owners = new Set(
    (await tx.select().from(systemOwner).where(eq(systemOwner.organizationId, ctx.organizationId))).map((o) =>
      owns(o.systemId, o.personId, o.kind),
    ),
  );
  const services = moduleOn(ctx.modules, "services");

  async function ownerOf(systemId: string, { name, email, kind, bare }: OwnerRef): Promise<string> {
    // Someone can be listed under an address, or under a name that several people have. If one of them already owns
    // this, that's who it is.
    const matches = people.named(bare ?? name);
    const already = !email || bare ? matches.find((p) => owners.has(owns(systemId, p.id, kind))) : undefined;
    if (already) return already.id;
    if (email) return (people.withEmail(email) ?? (await add({ name, email }))).id;
    if (matches.length > 1) {
      throw bad(`Owners: ${matches.length} people are called ${name}. Write it as ${name} <their email address>`);
    }
    return (matches[0] ?? (await add({ name }))).id;
  }
  async function add(input: { name: string; email?: string }) {
    const row = await addPerson(tx, ctx, input);
    people.save(row);
    return row;
  }

  return async (cells) => {
    const cost = costFrom(cells, costNow(known.get(systemKey(cells.name ?? ""))));
    const wanted = read("systems", createSystemInput, {
      ...filled(cells, "name", "vendorName", "category", "description", "url", "statusPageUrl"),
      ...filled(cells, "renewalDate", "contractUrl"),
      ...(cells.noticeDays && { noticeDays: wholeNumber("Notice days", cells.noticeDays) }),
      ...(cells.seats && { seats: wholeNumber("Seats", cells.seats) }),
      ...(cost && { cost }),
      ...(cells.kind && { kind: oneOf("Kind", cells.kind, SYSTEM_KINDS, KIND_LABEL) }),
      ...(cells.lifecycle && { lifecycle: oneOf("Lifecycle", cells.lifecycle, LIFECYCLES, LIFECYCLE_LABEL) }),
      ...(cells.criticality && {
        criticality: oneOf("Criticality", cells.criticality, CRITICALITIES, CRITICALITY_LABEL),
      }),
      ...(cells.isPlatform && { isPlatform: yesOrNo("Platform", cells.isPlatform) }),
    });
    const named = parseOwners(cells.owners ?? "");
    const current = known.get(systemKey(wanted.name));
    if (!services && (wanted.kind === "service" || current?.kind === "service")) {
      throw bad("This is a service. Turn on Services in the organization's settings first.");
    }
    const { name, ...details } = wanted;
    const now = costNow(current);
    // Each part is a column of its own.
    const costChanges = cost
      ? [
          ...(now?.amount !== cost.amount ? ["cost"] : []),
          ...(now?.currency !== cost.currency ? ["currency"] : []),
          ...(now?.period !== cost.period ? ["costPeriod"] : []),
        ]
      : [];
    const same = {
      ...current,
      ...(!costChanges.length && { cost: wanted.cost }),
      // "Microsoft Corp" is the Microsoft that's already there.
      ...(current?.vendorName &&
        wanted.vendorName &&
        vendorKey(current.vendorName) === vendorKey(wanted.vendorName) && { vendorName: wanted.vendorName }),
    } as Record<string, unknown>;
    const changes = Object.fromEntries(Object.entries(details).filter(([key, value]) => same[key] !== value));
    const system = current ? await updateDetails(tx, ctx, current, changes) : await addSystem(tx, ctx, wanted);
    if (!system) throw new AppError(409, "Someone just added a system with this name. Try again.");
    known.set(system.nameKey, system);
    const changed = current
      ? [...Object.keys(changes).filter((key) => key !== "cost"), ...costChanges]
      : Object.keys(cells);
    for (const owner of named) {
      const personId = await ownerOf(system.id, owner);
      const key = owns(system.id, personId, owner.kind);
      if (owners.has(key)) continue;
      await addOwner(tx, ctx, system, { personId, kind: owner.kind });
      owners.add(key);
      if (!changed.includes("owners")) changed.push("owners");
    }
    return { action: current ? (changed.length ? "update" : "unchanged") : "create", changed };
  };
};

const people: Importer = async (tx, ctx) => {
  // Teams before people, as deleting a team does.
  const teams: TeamRow[] = await tx
    .select()
    .from(team)
    .where(eq(team.organizationId, ctx.organizationId))
    .orderBy(asc(team.id))
    .for("share");
  const listed = await holdPeople(tx, ctx);
  const teamCalled = (name: string) =>
    teams.find((t) => t.name === name) ?? teams.find((t) => t.name.toLowerCase() === name.toLowerCase());

  return async (cells) => {
    const wanted = read("people", createPersonInput, filled(cells, "name", "email", "title"));
    const teamName = cells.team === undefined ? null : createTeamInput.safeParse({ name: cells.team });
    if (teamName && !teamName.success) throw bad(`Team: ${teamName.error.issues[0]?.message}`);
    const theirs = teamName ? teamCalled(teamName.data.name) : undefined;
    const differs = (p: PersonRow) => ({
      // Their address says who they are, so the name can be a correction.
      ...(wanted.email && p.name !== wanted.name ? { name: wanted.name } : {}),
      ...(wanted.title && p.title !== wanted.title ? { title: wanted.title } : {}),
    });
    const same = (p: PersonRow) => !Object.keys(differs(p)).length && (!teamName || (theirs && theirs.id === p.teamId));
    const matches = wanted.email ? [listed.withEmail(wanted.email)].filter((p) => !!p) : listed.named(wanted.name);
    const current = matches.length > 1 ? matches.find(same) : matches[0];
    if (!current && matches.length) {
      throw bad(`${matches.length} people are called ${wanted.name}. Add an email address to say which one.`);
    }
    if (current && same(current)) return { action: "unchanged", changed: [] };
    let teamId = theirs?.id;
    if (teamName && !teamId) {
      const added = await addTeam(tx, ctx, teamName.data);
      teams.push(added);
      teamId = added.id;
    }
    if (!current) {
      listed.save(await addPerson(tx, ctx, { ...wanted, ...(teamId ? { teamId } : {}) }));
      return { action: "create", changed: Object.keys(cells) };
    }
    const changes = differs(current);
    const moves = !!teamId && teamId !== current.teamId;
    listed.save(await changePerson(tx, ctx, current, { ...changes, ...(moves ? { teamId } : {}) }));
    return { action: "update", changed: [...Object.keys(changes), ...(moves ? ["team"] : [])] };
  };
};

const vendors: Importer = async (tx, ctx) => {
  // Systems before vendors, as changing a vendor does.
  await holdSystems(tx, ctx);
  const rows = await tx
    .select()
    .from(vendor)
    .where(eq(vendor.organizationId, ctx.organizationId))
    .orderBy(asc(vendor.id))
    .for("update");
  const known = new Map(rows.map((v) => [v.nameKey, v]));
  return async (cells) => {
    const wanted = read("vendors", createVendorInput, cells);
    const current = known.get(vendorKey(wanted.name));
    if (!current) {
      const added = await addVendor(tx, ctx, wanted);
      if (!added) throw new AppError(409, "Someone just added a vendor with this name. Try again.");
      known.set(added.nameKey, added);
      return { action: "create", changed: Object.keys(cells) };
    }
    const { name, ...details } = wanted;
    const changes = Object.fromEntries(
      Object.entries(details).filter(([key, value]) => current[key as keyof typeof details] !== value),
    );
    if (!Object.keys(changes).length) return { action: "unchanged", changed: [] };
    known.set(current.nameKey, await changeVendor(tx, ctx, current, changes));
    return { action: "update", changed: Object.keys(changes) };
  };
};

/** Only for systems that are listed already. */
const aiTools: Importer = async (tx, ctx) => {
  const showsServices = moduleOn(ctx.modules, "services");
  const listed = (await holdSystems(tx, ctx)).filter((s) => showsServices || s.kind === "system");
  const rows = await tx.select().from(aiProfile).where(eq(aiProfile.organizationId, ctx.organizationId));
  const known = new Map(rows.map((p) => [p.systemId, p]));
  return async (cells) => {
    const on = listed.find((s) => s.nameKey === systemKey(cells.name ?? ""));
    if (!on) throw bad(`There's no system called "${short(cells.name ?? "")}". Add it to Systems first.`);
    const current = known.get(on.id);
    const { riskLevel, expectedUsers, ...texts } = filled(
      cells,
      "riskLevel",
      "reviewDue",
      "expectedUsers",
      "conditions",
      "notes",
    );
    const wanted = {
      ...texts,
      ...(riskLevel ? { riskLevel: oneOf("Risk level", riskLevel, RISK_LEVELS, RISK_LEVEL_LABEL) } : {}),
      ...(expectedUsers ? { expectedUsers: wholeNumber("Expected users", expectedUsers) } : {}),
    };
    const kept = current && {
      riskLevel: current.riskLevel,
      reviewDue: current.reviewDue,
      expectedUsers: current.expectedUsers,
      conditions: current.conditions,
      notes: current.notes,
    };
    const input = read("ai-inventory", aiProfileInput, { ...kept, ...wanted });
    const changed = Object.keys(wanted).filter(
      (k) => !kept || input[k as keyof typeof input] !== kept[k as keyof typeof kept],
    );
    if (kept && !changed.length) return { action: "unchanged", changed };
    known.set(on.id, await writeProfile(tx, ctx, on, input));
    return { action: current ? "update" : "create", changed: current ? changed : Object.keys(cells) };
  };
};

const IMPORTERS: Record<Dataset, Importer> = { systems, people, vendors, "ai-inventory": aiTools };

/** Which cell of a row holds what. Headings match without spaces, punctuation or capitals. */
function findColumns(dataset: Dataset, headings: string[]) {
  const columns = DATASET_COLUMNS[dataset];
  const places = new Map<number, (typeof columns)[number]>();
  const ignored: string[] = [];
  headings.forEach((heading, i) => {
    const column = columns.find((c) => [c.header, ...(c.also ?? [])].some((name) => plain(name) === plain(heading)));
    if (column && !column.exportOnly && ![...places.values()].includes(column)) places.set(i, column);
    else if (heading.trim()) ignored.push(short(heading.trim()));
  });
  if (![...places.values()].some((c) => c.key === "name")) {
    throw bad(
      `The first line needs a column called "${columns[0]?.header}". Download the template to see every column.`,
    );
  }
  return { places, ignored };
}

/** Undoes everything when it's only a preview, or when a row has a problem. */
class Undo extends Error {}

/**
 * Adds and updates records from a CSV file, through the same steps as the forms, so the same rules and activity log
 * apply. A file goes in whole or not at all. A preview does all the work and then undoes it, so it says exactly what
 * applying would do. Nothing is ever erased: blank cells are left alone, and owners are only added.
 */
export async function importCsv(
  ctx: Context,
  dataset: Dataset,
  { csv, apply }: { csv: string; apply: boolean },
): Promise<ImportResult> {
  requireModule(ctx, DATASET_MODULE[dataset]);
  requireRole(ctx, "admin");
  if (csv.includes("\0")) throw bad("That isn't a CSV file. In your spreadsheet, choose to save or download as CSV.");
  const [headings = [], ...lines] = parseCsv(csv);
  const { places, ignored } = findColumns(dataset, headings);
  const wanted = lines.flatMap((row, i) => (row.some((cell) => cell.trim()) ? [{ row, line: i + 2 }] : []));
  if (!wanted.length) throw bad("There's nothing under the headings in that file");
  if (wanted.length > IMPORT_MAX_ROWS) {
    throw bad(`That file has ${wanted.length} rows. Split it into files of ${IMPORT_MAX_ROWS} or fewer.`);
  }

  const rows: ImportResult["rows"] = [];
  const counts: ImportResult["counts"] = { create: 0, update: 0, unchanged: 0, error: 0 };
  await inTenant(ctx, async (tx) => {
    // The entries go in together at the end, because writing each one would hold up everyone else's changes.
    const held: Entry[] = [];
    const run = await IMPORTERS[dataset](tx, Object.assign({}, ctx, { held }));
    for (const { row, line } of wanted) {
      const cells: Cells = {};
      for (const [i, { key }] of places) {
        const cell = unguarded((row[i] ?? "").trim());
        if (cell) cells[key] = cell;
      }
      const result = { line, name: short(cells.name ?? ""), changes: [] as string[], error: null };
      try {
        if (!cells.name) throw bad("This row has no name");
        const { action, changed } = await run(cells);
        const changes = [...places.values()].filter((c) => changed.includes(c.key)).map((c) => c.header);
        rows.push({ ...result, action, changes });
        counts[action]++;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        rows.push({ ...result, action: "error", error: error.message });
        counts.error++;
      }
    }
    if (!apply || counts.error) throw new Undo();
    await auditAll(tx, ctx, held);
  }).catch((error) => {
    if (!(error instanceof Undo)) throw error;
  });
  return { applied: apply && !counts.error, rows, counts, ignored };
}
