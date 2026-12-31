import { LIFECYCLES, type System, type SystemKind, type SystemUpdate } from "@palouse/schemas";
import { Alert, Icon, type IconName, TextField } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ApiError, api, modulesOn, queries, queryClient } from "../api.ts";
import {
  CLASS_LABEL,
  CRITICALITY_LABEL,
  KIND_PATH,
  LIFECYCLE_LABEL,
  plural,
  SYSTEM_STATUS_LABEL,
  TIER_LABEL,
} from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";
import { SystemLogo } from "../logo.tsx";
import { NeedsApproval } from "./system-approvals.tsx";

const KIND = {
  system: {
    title: "Systems",
    add: "Add system",
    addTo: "/systems/new",
    sub: "The systems your company runs on, who owns them, and where to get help.",
    empty: "No systems yet. They appear when you add an app that uses them, and an admin can add them here.",
  },
  service: {
    title: "Services",
    add: "Add service",
    addTo: "/services/new",
    sub: "Outside services your company relies on, like payroll, benefits and retirement plans.",
    empty: "No services yet. An admin can add them here.",
  },
} as const;

/** Without the module there's only the list of what apps connect to. */
export const Systems = () => (modulesOn() ? <SystemList kind="system" /> : <AppSystems />);
export const Services = () => <SystemList kind="service" />;

/** For a page that needs one to choose from. With Systems off, there's no list in the menu to add it from. */
export function AddSystemFirst() {
  const { org } = useMe();
  return (
    <p className="card p-4">
      {org.role === "admin" ? (
        <>
          There are no systems yet. <Link to="/systems/new">Add a system</Link> first.
        </>
      ) : (
        "There are no systems yet. Ask an admin to add one first."
      )}
    </p>
  );
}

const STATUS: Record<SystemUpdate["status"], [tone: string, icon: IconName]> = {
  operational: ["ok", "ok"],
  degraded: ["medium", "warn"],
  outage: ["critical", "warn"],
  maintenance: ["muted", "wait"],
};
export function SystemStatus({ status }: { status: SystemUpdate["status"] }) {
  const [tone, icon] = STATUS[status];
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={14} />
      {SYSTEM_STATUS_LABEL[status]}
    </span>
  );
}

function SystemList({ kind }: { kind: SystemKind }) {
  const words = KIND[kind];
  const { org } = useMe();
  const { data } = useSuspenseQuery(queries.systems);
  const { q = "" } = useSearch({ strict: false }) as { q?: string | number };
  const [search, setSearch] = useState(String(q));
  const [lifecycle, setLifecycle] = useState("");
  const all = data.flatMap((s) => (s.details?.kind === kind ? [{ ...s, details: s.details }] : []));
  const wanted = search.trim().toLowerCase();
  const shown = all.filter(
    ({ name, details: d, apps }) =>
      (!lifecycle || d.lifecycle === lifecycle) &&
      [name, d.vendorName, d.category, d.description, ...d.owners.map((o) => o.name), ...apps.map((a) => a.name)]
        .join(" ")
        .toLowerCase()
        .includes(wanted),
  );
  const rows = shown.map((s) => ({
    system: s,
    link: { to: KIND_PATH[kind], params: { id: s.id } } as const,
    about: [s.details.vendorName, s.details.category].filter(Boolean).join(", "),
    owners: [...new Set(s.details.owners.map((o) => o.name))].join(", ") || "No owner",
    status: s.details.problem?.status ?? "operational",
  }));
  return (
    <>
      <PageHeader title={words.title} sub={words.sub}>
        {org.role === "admin" && (
          <>
            {kind === "system" && (
              <>
                <Link to="/import" className="btn">
                  Import
                </Link>
                <Link to="/systems/well-known" className="btn">
                  Pick from a list
                </Link>
              </>
            )}
            <Link to={words.addTo} className="btn btn-primary">
              <Icon name="plus" />
              {words.add}
            </Link>
          </>
        )}
      </PageHeader>
      {all.length === 0 ? (
        <p className="card p-5">{words.empty}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              aria-label={`Search ${words.title.toLowerCase()}`}
              placeholder="A name, a vendor or an owner"
              className="input sm:max-w-[280px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              aria-label="Stage"
              className="input sm:max-w-[200px]"
              value={lifecycle}
              onChange={(e) => setLifecycle(e.target.value)}
            >
              <option value="">Every stage</option>
              {LIFECYCLES.map((l) => (
                <option key={l} value={l}>
                  {LIFECYCLE_LABEL[l]}
                </option>
              ))}
            </select>
          </div>
          {rows.length === 0 ? (
            <p className="card p-5">Nothing matches that search.</p>
          ) : (
            <>
              <div className="card hidden overflow-hidden md:block">
                <table className="table" aria-label={words.title}>
                  <thead>
                    <tr>
                      {["Name", "Owners", "Apps", "Stage", "How critical", "Status"].map((h) => (
                        <th key={h} scope="col">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ system: s, link, about, owners, status }) => (
                      <tr key={s.id}>
                        <th scope="row">
                          <div className="flex items-center gap-3">
                            <SystemLogo system={s} />
                            <div className="min-w-0 [overflow-wrap:anywhere]">
                              <Link {...link} className="row-link">
                                {s.name}
                              </Link>
                              <div className="small muted">{about}</div>
                            </div>
                          </div>
                        </th>
                        <td className="[overflow-wrap:anywhere]">{owners}</td>
                        <td>{s.apps.length}</td>
                        <td>{LIFECYCLE_LABEL[s.details.lifecycle]}</td>
                        <td>{CRITICALITY_LABEL[s.details.criticality]}</td>
                        <td>
                          <SystemStatus status={status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="card overflow-hidden md:hidden" aria-label={words.title}>
                {rows.map(({ system: s, link, about, owners, status }) => (
                  <li key={s.id} className="border-b border-(--line) last:border-0">
                    <Link {...link} className="flex gap-3 px-4 py-3 text-(--ink) no-underline">
                      <SystemLogo system={s} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="min-w-0 flex-1 text-base font-semibold">{s.name}</span>
                          {status !== "operational" && <SystemStatus status={status} />}
                        </span>
                        <span>{owners}</span>
                        <span className="small muted">
                          {[about, LIFECYCLE_LABEL[s.details.lifecycle], plural(s.apps.length, "app")]
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </>
  );
}

function AppSystems() {
  const { data: systems } = useSuspenseQuery(queries.systems);
  const { q = "" } = useSearch({ strict: false }) as { q?: string | number };
  const [search, setSearch] = useState(String(q));
  const wanted = search.trim().toLowerCase();
  const shown = systems.filter((s) => [s.name, ...s.apps.map((a) => a.name)].join(" ").toLowerCase().includes(wanted));
  return (
    <>
      <PageHeader title="Systems" sub="What your apps connect to, and which apps depend on each one." />
      {systems.length === 0 ? (
        <p className="card p-5">
          Nothing here yet. Systems appear when you add an app that uses them. <Link to="/apps/new">Add an app</Link>
        </p>
      ) : (
        <>
          <input
            type="search"
            aria-label="Search systems"
            placeholder="Search systems and apps"
            className="input sm:max-w-[280px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {shown.length === 0 && <p className="card p-5">No systems match that search.</p>}
          <ul className="grid gap-4 lg:grid-cols-2">
            {shown.map((s) => (
              <SystemCard key={s.id} system={s} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function SystemCard({ system }: { system: System }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="card flex flex-col gap-3 p-5">
      {editing ? (
        <Rename system={system} onDone={() => setEditing(false)} />
      ) : (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="[overflow-wrap:anywhere]">{system.name}</h2>
            <p className="small muted">{plural(system.apps.length, "app")} in use</p>
          </div>
          {system.canRename && (
            <button type="button" className="btn" aria-label={`Rename ${system.name}`} onClick={() => setEditing(true)}>
              Rename
            </button>
          )}
        </div>
      )}
      {system.apps.length > 0 && (
        <ul>
          {system.apps.map((a) => (
            <li key={a.id} className="border-t border-(--line) py-2.5 last:pb-0">
              <Link to="/apps/$id" params={{ id: a.id }} className="row-link [overflow-wrap:anywhere]">
                {a.name}
              </Link>
              <div className="small muted">
                {CLASS_LABEL[a.classification]} data, {TIER_LABEL[a.riskTier].toLowerCase()} app
                {a.detected && ", found in its code"}
              </div>
            </li>
          ))}
        </ul>
      )}
      <NeedsApproval system={system} />
    </li>
  );
}

export function Rename({ system, onDone }: { system: Pick<System, "id" | "name">; onDone: (id: string) => unknown }) {
  const { org } = useMe();
  const [name, setName] = useState(system.name);
  const save = useMutation({
    mutationFn: (combine: boolean) => api.updateSystem(system.id, { name, combine }),
    onSuccess: async ({ id }) => {
      // After combining, no list may still have the one that went, and its page has to move to the one that stays.
      queryClient.removeQueries({ type: "inactive" });
      await onDone(id);
      const gone = id === system.id ? null : system.id;
      await queryClient.invalidateQueries({ predicate: (q) => !gone || !q.queryKey.includes(gone) });
    },
  });
  const taken = org.role !== "member" && save.error instanceof ApiError && save.error.status === 409;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      <TextField
        label="System name"
        value={name}
        maxLength={120}
        required
        onChange={(e) => {
          setName(e.target.value);
          save.reset();
        }}
      />
      {save.error && (
        <Alert>
          {save.error.message}
          {taken && ". Combine them if they're the same thing. This can't be undone."}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {taken ? (
          <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate(true)}>
            Combine them
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            Save
          </button>
        )}
        <button type="button" className="btn" onClick={() => onDone(system.id)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
