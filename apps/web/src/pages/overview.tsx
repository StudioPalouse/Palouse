import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { modulesOn, queries } from "../api.ts";
import { formatMoment, KIND_PATH, plural, SYSTEM_STATUS_LABEL } from "../format.ts";
import { moreGroups, PageHeader, useMe } from "../layout.tsx";
import { ActivityEntries } from "./activity.tsx";
import { Apps } from "./apps.tsx";
import { LinkGroup, Row } from "./directory.tsx";
import { SwitchOrganization } from "./organization.tsx";

/** The first page. Without modules that's the apps, as it was before there were any. */
export const Home = () => (modulesOn() ? <Overview /> : <Apps />);

function Overview() {
  const { org } = useMe();
  const { data } = useSuspenseQuery(queries.overview);
  const { counts, problems, waiting, appsWithoutOwner, systemsWithoutOwner, activity } = data;
  const parts: [LinkProps["to"], string, number | null][] = [
    ["/apps", "Apps in use", counts.apps],
    ["/findings", "Open findings", counts.findings],
    ["/systems", "Systems", counts.systems],
    ["/services", "Services", counts.services],
    ["/vendors", "Vendors", counts.vendors],
    ["/people", "People", counts.people],
    ["/teams", "Teams", counts.teams],
  ];
  const shown = parts.filter(([, , n]) => n !== null);
  const quiet = !problems.length && !waiting.length && !appsWithoutOwner.total && !systemsWithoutOwner.total;
  return (
    <>
      <PageHeader title="Overview" sub={`What ${org.name} runs on, and what needs someone.`} />
      <ul
        className="card grid grid-cols-2 overflow-hidden sm:grid-cols-[repeat(auto-fit,minmax(110px,1fr))]"
        aria-label="Counts"
      >
        {shown.map(([to, label, n]) => (
          <li key={label}>
            <Link to={to} className="finding-row h-full flex-col items-start! gap-0!">
              <span className="text-[22px] leading-7 font-semibold tabular-nums">{n}</span>
              <span className="small muted">{label}</span>
            </Link>
          </li>
        ))}
      </ul>
      {quiet && <p className="card p-5">Nothing needs attention right now.</p>}
      {problems.length > 0 && (
        <LinkGroup title={`Not working as usual (${problems.length})`}>
          {problems.map((s) => (
            <Row
              key={s.id}
              to={KIND_PATH[s.kind]}
              params={{ id: s.id }}
              name={s.name}
              about={`${SYSTEM_STATUS_LABEL[s.problem.status]} as of ${formatMoment(s.problem.createdAt)}`}
            />
          ))}
        </LinkGroup>
      )}
      {waiting.length > 0 && (
        <LinkGroup title={`Waiting for you (${waiting.length})`}>
          {waiting.map((r) => (
            <Row
              key={r.id}
              to="/apps/requests/$id"
              params={{ id: r.id }}
              name={r.name}
              about="A request for a new app"
            />
          ))}
        </LinkGroup>
      )}
      {appsWithoutOwner.total > 0 && (
        <LinkGroup title={`Apps with no owner (${appsWithoutOwner.total})`}>
          {appsWithoutOwner.first.map((a) => (
            <Row key={a.id} to="/apps/$id" params={{ id: a.id }} name={a.name} />
          ))}
          {appsWithoutOwner.total > appsWithoutOwner.first.length && (
            <Row to="/apps" name={`See all ${plural(counts.apps, "app")}`} />
          )}
        </LinkGroup>
      )}
      {systemsWithoutOwner.total > 0 && (
        <LinkGroup
          title={`${counts.services === null ? "Systems" : "Systems and services"} with no owner (${systemsWithoutOwner.total})`}
        >
          {systemsWithoutOwner.first.map((s) => (
            <Row key={s.id} to={KIND_PATH[s.kind]} params={{ id: s.id }} name={s.name} />
          ))}
          {systemsWithoutOwner.total > systemsWithoutOwner.first.length && <Row to="/systems" name="See all systems" />}
        </LinkGroup>
      )}
      {activity && activity.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center gap-3 px-1">
            <h2 className="flex-1">Recent activity</h2>
            <Link to="/activity">See all</Link>
          </div>
          <ActivityEntries events={activity} />
        </section>
      )}
    </>
  );
}

/** On phones, where the bar has no room for everything. */
export function More() {
  const { org } = useMe();
  return (
    <>
      <PageHeader title="More" sub={`Everything else in ${org.name}.`} />
      <SwitchOrganization />
      {moreGroups(org.role).map((g) => (
        <LinkGroup key={g.label} title={g.label}>
          {g.items.map((item) => (
            <Row key={item.to} to={item.to} name={item.label} />
          ))}
        </LinkGroup>
      ))}
    </>
  );
}
