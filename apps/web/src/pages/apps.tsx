import { type App, BUILDER_TOOLS } from "@palouse/schemas";
import { Alert, Icon, Status } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, formatDay, formatPlainDay, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import {
  AddressCheck,
  AddressRemoved,
  AppFindings,
  countsText,
  isActive,
  ReleaseStatus,
  useScan,
} from "./findings.tsx";
import { RequestList } from "./requests.tsx";
import { UploadCode } from "./upload.tsx";

const FILTERS = { active: "In use", requests: "Requests", retired: "Retired" } as const;

export function Apps() {
  const { data: apps } = useSuspenseQuery({
    ...queries.apps,
    refetchInterval: (q) => (q.state.data?.some((a) => a.status === "scanning") ? 5_000 : false),
  });
  const { data: requests } = useSuspenseQuery(queries.requests);
  const { org } = useMe();
  const [filter, setFilter] = useState<keyof typeof FILTERS>("active");
  const [search, setSearch] = useState("");
  const active = apps.filter((a) => a.status !== "retired");
  const critical = active.filter((a) => a.riskTier === "business-critical").length;
  const wanted = search.trim().toLowerCase();
  // Once there's an app, the request is on the app's page.
  const pending = requests.filter((r) => !r.app);
  const asked = pending.filter((r) => `${r.name} ${r.purpose} ${r.requestedBy}`.toLowerCase().includes(wanted));
  const yours = pending.filter((r) =>
    r.status === "asked" ? r.isYours : r.status === "waiting" && org.role !== "member",
  ).length;
  /** With AI governance on, every request is on the Requests page instead. */
  const elsewhere = modulesOn("ai");
  const shown = apps
    .filter((a) => (a.status === "retired") === (filter === "retired"))
    .filter((a) =>
      [
        a.name,
        a.description,
        a.owner?.name,
        a.team?.name,
        BUILDER_TOOLS[a.builderTool],
        a.source?.fullName,
        ...a.systems.map((s) => s.name),
      ]
        .join(" ")
        .toLowerCase()
        .includes(wanted),
    );
  return (
    <>
      <PageHeader
        title="Apps"
        sub={
          active.length ? `${plural(active.length, "app")} in use, ${critical} business-critical.` : "Nothing here yet."
        }
      >
        <Link to="/apps/requests/new" className="btn">
          Ask for a new app
        </Link>
        <Link to="/apps/new" className="btn btn-primary">
          <Icon name="plus" />
          Add app
        </Link>
      </PageHeader>
      {yours > 0 && filter !== "requests" && (
        <section className="card flex flex-wrap items-center gap-3 p-4">
          <p className="flex-[1_1_200px]">
            {plural(yours, "request")} for a new app {yours === 1 ? "needs" : "need"} an answer from you.
          </p>
          {elsewhere ? (
            <Link to="/requests" className="btn">
              See requests
            </Link>
          ) : (
            <button type="button" className="btn" onClick={() => setFilter("requests")}>
              See requests
            </button>
          )}
        </section>
      )}
      {apps.length === 0 && (elsewhere || requests.length === 0) ? (
        <section className="card flex flex-col items-start gap-3 p-6">
          <h2>Add your first app</h2>
          <p className="max-w-[60ch]">
            Start with one your team already uses. Point Palouse at its repo and it fills in most of the details.
          </p>
          <Link to="/apps/new" className="btn btn-primary">
            Add app
          </Link>
        </section>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <fieldset className="choices" aria-label="Show">
              {(Object.keys(FILTERS) as (keyof typeof FILTERS)[])
                .filter((key) => key !== "requests" || !elsewhere)
                .map((key) => (
                  <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                    {FILTERS[key]}
                  </button>
                ))}
            </fieldset>
            <input
              type="search"
              aria-label={filter === "requests" ? "Search requests" : "Search apps"}
              placeholder={filter === "requests" ? "Search requests" : "Search apps, owners, systems"}
              className="input sm:ml-auto sm:max-w-[280px]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {filter === "requests" ? (
            asked.length ? (
              <RequestList requests={asked} />
            ) : (
              <p className="card p-5">
                {wanted ? "No requests match that search." : "No open requests. Ask for a new app before you build it."}
              </p>
            )
          ) : shown.length === 0 ? (
            <p className="card p-5">
              {wanted
                ? "No apps match that search."
                : filter === "retired"
                  ? "No retired apps."
                  : "No apps in use. Add one that your team already uses."}
            </p>
          ) : (
            <AppList apps={shown} />
          )}
        </>
      )}
    </>
  );
}

const sourceLabel = (a: App) =>
  a.source
    ? [a.source.fullName, a.source.folder].filter(Boolean).join("/")
    : a.sourceKind === "upload"
      ? "Uploaded code"
      : "URL only";

function AppList({ apps }: { apps: App[] }) {
  return (
    <>
      <div className="card hidden overflow-hidden md:block">
        <table className="table" aria-label="Apps">
          <thead>
            <tr>
              {["App", "Owner", "Built with", "Systems", "Risk tier", "Status"].map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.id}>
                <th scope="row">
                  <Link to="/apps/$id" params={{ id: a.id }} className="row-link">
                    {a.name}
                  </Link>
                  <div className="small muted [overflow-wrap:anywhere]">{sourceLabel(a)}</div>
                </th>
                <td>
                  {a.owner?.name ?? "No owner"}
                  <div className="small muted">{a.team?.name}</div>
                </td>
                <td>{BUILDER_TOOLS[a.builderTool]}</td>
                <td>{a.systems.map((s) => s.name).join(", ") || <span className="muted">None listed</span>}</td>
                <td>{TIER_LABEL[a.riskTier]}</td>
                <td>
                  <Status status={a.status} />
                  {a.openFindings && <div className="small muted pt-1">{countsText(a.openFindings)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="card overflow-hidden md:hidden" aria-label="Apps">
        {apps.map((a) => (
          <li key={a.id} className="border-b border-(--line) last:border-0">
            <Link
              to="/apps/$id"
              params={{ id: a.id }}
              className="flex flex-col gap-1 px-4 py-3 text-(--ink) no-underline"
            >
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-base font-semibold [overflow-wrap:anywhere]">{a.name}</span>
                <Status status={a.status} />
              </span>
              <span>{[a.owner?.name ?? "No owner", a.team?.name].filter(Boolean).join(", ")}</span>
              <span className="small muted">
                {TIER_LABEL[a.riskTier]}, {sourceLabel(a)}
              </span>
              {a.openFindings && countsText(a.openFindings) && (
                <span className="small">Open findings: {countsText(a.openFindings)}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

export function AppDetail() {
  const { id } = useParams({ from: "/shell/apps/$id" });
  const { data: app } = useSuspenseQuery({
    ...queries.app(id),
    refetchInterval: (q) => (q.state.data?.status === "scanning" || isActive(q.state.data?.lastCheck) ? 2_000 : false),
  });
  const scan = useScan(id);
  const retired = app.status === "retired";
  const canScan = !!app.source && !retired;
  const retire = useMutation({
    mutationFn: () => api.updateApp(id, { retired: !retired }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <>
      <PageHeader back={<Back to="/apps">Apps</Back>} title={app.name} sub={app.description || "No description yet."}>
        {app.canEdit && (
          <>
            <button type="button" className="btn" disabled={retire.isPending} onClick={() => retire.mutate()}>
              {retired ? "Bring back" : "Retire"}
            </button>
            <Link to="/apps/$id/edit" params={{ id }} className={canScan ? "btn" : "btn btn-primary"}>
              Edit
            </Link>
            {canScan && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={scan.isPending || app.status === "scanning"}
                onClick={() => scan.mutate()}
              >
                {app.status === "scanning" ? "Scanning" : app.lastScan ? "Scan again" : "Scan"}
              </button>
            )}
          </>
        )}
      </PageHeader>
      {retire.error && <Alert>{retire.error.message}</Alert>}
      {scan.error && <Alert>{scan.error.message}</Alert>}
      {app.source?.problem && !retired && (
        <Alert>
          {app.source.problem === "private"
            ? "This app's repo is private now. An admin or reviewer has to link it again before it can be scanned."
            : "Palouse can't read this app's repo anymore. Check that it still exists, and that Palouse has access to it on GitHub."}{" "}
          {app.canEdit && (
            <Link to="/apps/$id/repo" params={{ id }}>
              Link a repo
            </Link>
          )}
        </Alert>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <ReleaseStatus app={app} />
          {app.canEdit && !app.source && !retired && app.status !== "scanning" && <UploadCode app={app} />}
          {app.leftFindings && !retired && <AddressRemoved app={app} left={app.leftFindings} />}
          {app.canEdit && app.deployedUrl && !retired && <AddressCheck app={app} />}
          {app.canEdit && <AppFindings app={app} />}
        </div>
        <aside className="flex flex-col gap-4">
          <section className="card flex flex-col gap-3.5 p-5">
            <h2>About</h2>
            <dl className="facts">
              <dt>Owner</dt>
              <dd>{app.owner?.name ?? "No owner"}</dd>
              <dt>Team</dt>
              <dd>{app.team?.name ?? "Not set"}</dd>
              <dt>Built with</dt>
              <dd>
                {BUILDER_TOOLS[app.builderTool]}
                <Evidence items={app.source?.builderEvidence} />
              </dd>
              <dt>Risk tier</dt>
              <dd>{TIER_LABEL[app.riskTier]}</dd>
              <dt>Source</dt>
              <dd>
                {app.source ? (
                  <a href={app.source.url} target="_blank" rel="noreferrer">
                    {sourceLabel(app)}
                  </a>
                ) : (
                  sourceLabel(app)
                )}
              </dd>
              <dt>Live at</dt>
              <dd>
                {app.deployedUrl ? (
                  <a href={app.deployedUrl} target="_blank" rel="noreferrer">
                    {new URL(app.deployedUrl).host}
                  </a>
                ) : (
                  "Not set"
                )}
              </dd>
              <dt>Deployed</dt>
              <dd>{app.deployedAt ? formatPlainDay(app.deployedAt) : "Not set"}</dd>
              <dt>Added</dt>
              <dd>{formatDay(app.createdAt)}</dd>
              {app.requestId && (
                <>
                  <dt>Request</dt>
                  <dd>
                    <Link to="/apps/requests/$id" params={{ id: app.requestId }}>
                      See what was asked for
                    </Link>
                  </dd>
                </>
              )}
            </dl>
          </section>
          <section className="card flex flex-col gap-2.5 p-5">
            <h2>Systems it uses</h2>
            {app.systems.length === 0 && <p>None listed.</p>}
            {app.systems.map((s) => (
              <div key={s.id}>
                {s.name}
                <div className="small muted">{CLASS_LABEL[s.classification]} data</div>
                <Evidence items={s.evidence} />
              </div>
            ))}
          </section>
        </aside>
      </div>
    </>
  );
}

/** Where Palouse found something in the code. */
export function Evidence({ items = [] }: { items?: string[] | undefined }) {
  return items.length ? <div className="small muted [overflow-wrap:anywhere]">Found: {items.join(", ")}</div> : null;
}
