import {
  DATASET_COLUMNS,
  type Dataset,
  type FoundApp,
  type ImportAction,
  type ImportResult,
  type Integrations,
  type Module,
} from "@palouse/schemas";
import { Alert, Icon, SelectField, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries, queryClient } from "../api.ts";
import { formatMoment, plural } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";
import { Rows } from "./directory.tsx";

const DATASETS: Record<Dataset, { title: string; about: string; matches: string }> = {
  systems: {
    title: "Systems and services",
    about: "Vendor, stage, how critical it is, and owners",
    matches:
      "Rows match by name. A vendor or an owner who isn't here yet is added. Write owners as Jane Doe <jane@example.com> (Business owner), with a semicolon between two. Owners are added and never taken away.",
  },
  people: {
    title: "People",
    about: "Email address, job title and team",
    matches:
      "Rows match by email address, or by name if there isn't one. A team that isn't here yet is added. Being listed doesn't let anyone sign in.",
  },
  vendors: {
    title: "Vendors",
    about: "Website, status page, security page and who to contact",
    matches: "Rows match by name.",
  },
  "ai-inventory": {
    title: "AI tools",
    about: "Risk level, conditions, expected users and when to look again",
    matches: "Rows match a system or service by name, so add those first. Blank cells change nothing.",
  },
};
/** Null for what comes with any module. */
const MODULE: Record<Dataset, Module | null> = {
  systems: "systems",
  people: null,
  vendors: "vendors",
  "ai-inventory": "ai",
};
const useDatasets = () => (Object.keys(DATASETS) as Dataset[]).filter((d) => modulesOn(MODULE[d] ?? undefined));

export function ImportExport() {
  const { org } = useMe();
  const isAdmin = org.role === "admin";
  return (
    <>
      <PageHeader
        title="Import and export"
        sub={`Bring in lists you already keep, and take out what's in ${org.name}.`}
      >
        {isAdmin && (
          <Link to="/systems/well-known" className="btn">
            Pick systems from a list
          </Link>
        )}
      </PageHeader>
      {isAdmin ? (
        <>
          {modulesOn("systems") && <Entra />}
          <ImportFile />
        </>
      ) : (
        <p className="card p-5">Only admins can import. If you have a list to bring in, ask one of them.</p>
      )}
      <Export />
    </>
  );
}

function Export() {
  const datasets = useDatasets();
  const save = useMutation({ mutationFn: (dataset: Dataset) => api.export(dataset) });
  return (
    <section className="flex flex-col gap-2" aria-labelledby="export">
      <h2 id="export" className="px-1">
        Export
      </h2>
      <p className="px-1">
        CSV files open in Excel, Numbers and Google Sheets. You can change one and import it again.
      </p>
      {save.error && <Alert>{save.error.message}</Alert>}
      <Rows label="Export">
        {datasets.map((d) => (
          <li key={d} className="flex flex-wrap items-center gap-3 border-b border-(--line) px-4 py-3 last:border-0">
            <div className="min-w-0 flex-[1_1_200px]">
              <div className="font-semibold">{DATASETS[d].title}</div>
              <div className="small muted">{DATASETS[d].about}</div>
            </div>
            <button
              type="button"
              className="btn"
              aria-label={`Download ${DATASETS[d].title.toLowerCase()}`}
              disabled={save.isPending}
              onClick={() => save.mutate(d)}
            >
              Download CSV
            </button>
          </li>
        ))}
      </Rows>
    </section>
  );
}

/** Older versions of Excel don't save as UTF-8, which would turn accents into question marks. */
async function readText(file: File) {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function ImportFile() {
  const datasets = useDatasets();
  const [dataset, setDataset] = useState<Dataset>("systems");
  const [file, setFile] = useState<File | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const run = useMutation({
    // Read again each time, so what's checked is what's in the file now.
    mutationFn: async (apply: boolean) => {
      if (!file) throw new Error("Choose a file first");
      const csv = await readText(file).catch(() => {
        throw new Error("Can't read that file. If you changed it, choose it again.");
      });
      return api.import(dataset, { csv, apply });
    },
    onSuccess: async (result) => {
      if (!result.applied) return;
      setDone(result);
      setFile(null);
      await queryClient.invalidateQueries();
    },
  });
  const template = useMutation({ mutationFn: () => api.export(dataset, true) });
  const result = run.data?.applied ? null : run.data;
  const ready = result && !result.counts.error ? result.counts.create + result.counts.update : 0;
  const columns = DATASET_COLUMNS[dataset].filter((c) => !c.exportOnly).map((c) => c.header);
  const restart = () => {
    run.reset();
    setDone(null);
  };
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="import">
      <h2 id="import">Import a CSV file</h2>
      <p>
        You see what each row will do before anything changes. Blank cells leave what's here alone, so an import never
        erases anything. If one row has a problem, nothing is imported.
      </p>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setDone(null);
          run.mutate(false);
        }}
      >
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <SelectField
            label="What's in it"
            value={dataset}
            onChange={(e) => {
              setDataset(e.target.value as Dataset);
              restart();
            }}
          >
            {datasets.map((d) => (
              <option key={d} value={d}>
                {DATASETS[d].title}
              </option>
            ))}
          </SelectField>
          <TextField
            // Emptied once it's imported.
            key={done ? "done" : "choosing"}
            label="CSV file"
            type="file"
            accept=".csv,text/csv"
            required
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              run.reset();
            }}
          />
        </div>
        <div className="small muted flex flex-col gap-1">
          <p>Columns: {columns.join(", ")}. Only the first is needed, and the order doesn't matter.</p>
          <p>{DATASETS[dataset].matches}</p>
        </div>
        {(run.error ?? template.error) && <Alert>{(run.error ?? template.error)?.message}</Alert>}
        {done && (
          <p role="status">
            Imported {plural(done.counts.create, "new row")} and {plural(done.counts.update, "change")}.{" "}
            <Link
              className="underline"
              to={dataset === "systems" ? "/systems" : dataset === "people" ? "/people" : "/vendors"}
            >
              See the list
            </Link>
          </p>
        )}
        {result && <Preview result={result} />}
        <div className="flex flex-wrap gap-2">
          {ready > 0 && (
            <button type="button" className="btn btn-primary" disabled={run.isPending} onClick={() => run.mutate(true)}>
              Import {plural(ready, "row")}
            </button>
          )}
          <button
            // A new button when it stops being the main one, so its colors don't fade through something unreadable.
            key={ready ? "again" : "first"}
            type="submit"
            className={`btn ${ready ? "" : "btn-primary"}`}
            disabled={!file || run.isPending}
          >
            {run.isPending ? "Working on it" : result ? "Check again" : "Check the file"}
          </button>
          <button type="button" className="btn" disabled={template.isPending} onClick={() => template.mutate()}>
            Download a template
          </button>
        </div>
      </form>
    </section>
  );
}

const ACTION: Record<ImportAction, string> = {
  error: "Problem",
  create: "New",
  update: "Changes",
  unchanged: "No change",
};
const ORDER = Object.keys(ACTION);
const SHOWN = 100;

function Preview({ result: { rows, counts, ignored } }: { result: ImportResult }) {
  const listed = rows
    .filter((r) => r.action !== "unchanged")
    .sort((a, b) => ORDER.indexOf(a.action) - ORDER.indexOf(b.action) || a.line - b.line);
  return (
    <div className="flex flex-col gap-3">
      <p role="status">
        <strong>
          {counts.error
            ? `${plural(counts.error, "row")} to fix. Nothing was imported.`
            : listed.length
              ? "Ready to import. Nothing has changed yet."
              : "Everything in this file is already here."}
        </strong>{" "}
        {plural(counts.create, "new row")}, {plural(counts.update, "change")}, {counts.unchanged} the same.
      </p>
      {ignored.length > 0 && <p>Columns that aren't imported: {ignored.join(", ")}.</p>}
      {listed.length > 0 && (
        <ul className="rounded-(--radius-card) border border-(--line)" aria-label="Rows">
          {listed.slice(0, SHOWN).map((r) => (
            <li
              key={r.line}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-(--line) px-4 py-3 last:border-0"
            >
              <span className="small muted tabular-nums">Line {r.line}</span>
              <span className="font-semibold [overflow-wrap:anywhere]">{r.name || "No name"}</span>
              <span className={`pill pill-${r.action === "error" ? "critical" : "muted"}`}>
                {r.action === "error" && <Icon name="warn" size={14} />}
                {ACTION[r.action]}
              </span>
              {(r.error || r.action === "update") && (
                <span className="basis-full [overflow-wrap:anywhere]">{r.error ?? r.changes.join(", ")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {listed.length > SHOWN && <p>And {listed.length - SHOWN} more.</p>}
    </div>
  );
}

/** What Microsoft's side ended in. Only these words are shown, whatever the address says. */
const RESULTS: Record<string, string> = {
  expired: "That took too long, or someone else started it. Connect again.",
  "not-allowed": "Only an admin of this organization can connect it.",
  canceled: "Nothing was connected, because it wasn't approved at Microsoft.",
  "not-admin":
    "Microsoft couldn't confirm that you administer that tenant. Sign in as a Global Administrator or a Privileged Role Administrator.",
  failed: "Microsoft didn't answer. Try again in a minute.",
};

function Entra() {
  const { entra: result } = useSearch({ strict: false }) as { entra?: string };
  const { data } = useQuery(queries.integrations);
  if (!data?.entra.available && !data?.entra.connection) return null;
  const { connection, available } = data.entra;
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="entra">
      <h2 id="entra">Microsoft Entra ID</h2>
      {result && Object.hasOwn(RESULTS, result) && !connection && <Alert>{RESULTS[result]}</Alert>}
      {connection ? <Connected connection={connection} available={available} /> : <Connect />}
    </section>
  );
}

function Connect() {
  const connect = useMutation({ mutationFn: api.connectEntra, onSuccess: ({ url }) => location.assign(url) });
  return (
    <>
      <p>
        See the apps your company signs in to with Microsoft, and pick which ones to add as systems. A Microsoft admin
        approves it, then signs in so we know the tenant is yours.
      </p>
      <p>
        Palouse can read your list of apps, and can't change anything at Microsoft. It only looks when an admin asks.
      </p>
      {connect.error && <Alert>{connect.error.message}</Alert>}
      <button
        type="button"
        className="btn self-start"
        disabled={connect.isPending || connect.isSuccess}
        onClick={() => connect.mutate()}
      >
        Connect Microsoft Entra ID
      </button>
    </>
  );
}

function Connected({
  connection,
  available,
}: {
  connection: NonNullable<Integrations["entra"]["connection"]>;
  available: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queries.integrations.queryKey });
  const find = useMutation({ mutationFn: api.findEntraApps, onSuccess: refresh });
  const disconnect = useMutation({ mutationFn: api.disconnectEntra, onSuccess: refresh });
  return (
    <>
      <p className="[overflow-wrap:anywhere]">
        Connected to tenant {connection.tenantId}.{" "}
        {connection.lastCheckedAt
          ? `Last checked ${formatMoment(connection.lastCheckedAt)}.`
          : "Look for apps to see what your company signs in to."}
      </p>
      {(find.error ?? disconnect.error) && <Alert>{(find.error ?? disconnect.error)?.message}</Alert>}
      {find.data && <FoundApps key={find.submittedAt} apps={find.data} />}
      {asking ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-[1_1_220px]">
            Systems you added stay. To take away Palouse's access as well, remove it from Enterprise applications in
            Entra.
          </span>
          <button
            type="button"
            className="btn danger"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </button>
          <button type="button" className="btn" onClick={() => setAsking(false)}>
            Keep it
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {available && (
            <button type="button" className="btn" disabled={find.isPending} onClick={() => find.mutate()}>
              {find.isPending ? "Asking Microsoft" : find.data ? "Look again" : "Look for apps"}
            </button>
          )}
          <button
            type="button"
            className="btn"
            aria-label="Disconnect Microsoft Entra ID"
            onClick={() => setAsking(true)}
          >
            Disconnect
          </button>
        </div>
      )}
    </>
  );
}

function FoundApps({ apps }: { apps: FoundApp[] }) {
  const fresh = apps.filter((a) => !a.listed);
  // The ones we recognize are ticked. The rest are often tests and leftovers, so a person decides.
  const [picked, setPicked] = useState(() => new Set(fresh.filter((a) => a.known).map((a) => a.id)));
  const add = useMutation({
    mutationFn: async () => {
      const wanted = fresh
        .filter((a) => picked.has(a.id))
        .map(({ name, vendorName, category, url }) => ({ name, vendorName, category, url }));
      let added = 0;
      for (let i = 0; i < wanted.length; i += 200) {
        added += (await api.createSystems(wanted.slice(i, i + 200))).created.length;
      }
      return added;
    },
    onSettled: () => queryClient.invalidateQueries(),
  });
  if (add.isSuccess) {
    return (
      <p role="status">
        Added {plural(add.data, "system")}.{" "}
        <Link to="/systems" className="underline">
          See the list
        </Link>
      </p>
    );
  }
  if (!fresh.length) {
    return (
      <p role="status">
        {apps.length ? "Every app we found is already in your list." : "We found no apps there with single sign-on."}
      </p>
    );
  }
  const here = apps.length - fresh.length;
  return (
    <div className="flex flex-col gap-3">
      <p role="status">
        Found {plural(fresh.length, "app")} to choose from{here > 0 && `, and ${here} already in your list`}. We ticked
        the ones we know.
      </p>
      <ul
        className="grid max-h-[480px] overflow-y-auto rounded-(--radius-card) border border-(--line)"
        aria-label="Apps in Entra"
      >
        {fresh.map((a) => (
          <li key={a.id} className="border-b border-(--line) last:border-0">
            <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
              <input
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-(--primary)"
                checked={picked.has(a.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(a.id);
                  else next.delete(a.id);
                  setPicked(next);
                }}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-semibold">{a.name}</span>
                <span className="small muted block">
                  {[a.vendorName, a.category, a.appName !== a.name && `"${a.appName}" in Entra`]
                    .filter(Boolean)
                    .join(", ") || "Not one we know"}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {add.error && <Alert>{add.error.message}</Alert>}
      <button
        type="button"
        className="btn btn-primary self-start"
        disabled={!picked.size || add.isPending}
        onClick={() => add.mutate()}
      >
        Add {plural(picked.size, "system")}
      </button>
    </div>
  );
}
