import type { GettingStarted, Overview as OverviewData, Renewal } from "@palouse/schemas";
import { Alert, Icon } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries, queryClient } from "../api.ts";
import { formatMoment, formatPlainDay, KIND_PATH, noticeBy, plural, SYSTEM_STATUS_LABEL, today } from "../format.ts";
import {
  moreGroups,
  PageHeader,
  useMe,
  useSignOut,
  useWaitingApprovals,
  useWaitingSystems,
  useWaitingWaivers,
} from "../layout.tsx";
import { ActivityEntries } from "./activity.tsx";
import { Apps } from "./apps.tsx";
import { LinkGroup, Row } from "./directory.tsx";
import { incidentRow } from "./incidents.tsx";
import { SwitchOrganization } from "./organization.tsx";
import { phoneLink } from "./vendors.tsx";
import { WAIVER_ASKS } from "./waivers.tsx";

/** The first page. Without modules that's the apps, as it was before there were any. */
export const Home = () => (modulesOn() ? <Overview /> : <Apps />);

function Overview() {
  const { org } = useMe();
  const { data } = useSuspenseQuery(queries.overview);
  const { data: started } = useQuery({ ...queries.gettingStarted, enabled: org.role === "admin" });
  const {
    counts,
    problems,
    submissions,
    aiRequests,
    incidents,
    renewals,
    waiting,
    appsWithoutOwner,
    systemsWithoutOwner,
    artifactsWithoutOwner,
    activity,
  } = data;
  const parts: [LinkProps["to"], string, number | null][] = [
    ["/apps", "Apps in use", counts.apps],
    ["/findings", "Open findings", counts.findings],
    ["/systems", "Systems", counts.systems],
    ["/services", "Services", counts.services],
    ["/vendors", "Vendors", counts.vendors],
    ["/use-cases", "Use cases", counts.useCases],
    ["/artifacts", "Artifacts", counts.artifacts],
    ["/ai-tools", "AI tools", counts.aiTools],
    ["/people", "People", counts.people],
    ["/teams", "Teams", counts.teams],
  ];
  const shown = parts.filter(([, , n]) => n !== null);
  const approvals = useWaitingApprovals();
  const waivers = useWaitingWaivers();
  const toUse = useWaitingSystems();
  const waitingFor =
    approvals.length + waivers.length + toUse.length + waiting.length + submissions.length + aiRequests.length;
  const quiet =
    !problems.length &&
    !incidents?.length &&
    !waitingFor &&
    !renewals.total &&
    !appsWithoutOwner.total &&
    !systemsWithoutOwner.total &&
    !artifactsWithoutOwner.total;
  return (
    <>
      <PageHeader title="Home" sub={`What ${org.name} runs on, and what needs someone.`} />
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
      {started?.show && <Checklist {...started} />}
      {quiet && !started?.show && <p className="card p-5">Nothing needs attention right now.</p>}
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
      {incidents && incidents.length > 0 && (
        <LinkGroup title={`Open security incidents (${incidents.length})`}>
          {incidents.map((i) => incidentRow(i))}
        </LinkGroup>
      )}
      {waitingFor > 0 && (
        <LinkGroup title={`Waiting for you (${waitingFor})`}>
          {approvals.map((a) => (
            <Row
              key={a.id}
              to="/approvals/$id"
              params={{ id: a.id }}
              name={a.app.name}
              about={`A release that ${a.isYours ? "you" : a.requestedBy} asked to approve`}
            />
          ))}
          {waivers.map((w) => (
            <Row
              key={w.id}
              to="/findings/$id"
              params={{ id: w.finding.id }}
              name={w.finding.title}
              about={`${WAIVER_ASKS[w.kind]}, in ${w.app.name}`}
            />
          ))}
          {toUse.map((a) => (
            <Row
              key={a.id}
              to="/approvals/systems/$id"
              params={{ id: a.id }}
              name={`${a.system.name} in ${a.app.name}`}
              about={a.state === "reason" ? "Say why the app uses it" : "A system that needs approval"}
            />
          ))}
          {submissions.map((s) => (
            <Row
              key={s.id}
              to={s.type === "use_case" ? "/use-cases/$id" : "/artifacts/$id"}
              params={{ id: s.id }}
              name={s.name}
              about={`${s.type === "use_case" ? "A use case" : "An artifact"} from ${s.submittedBy}`}
            />
          ))}
          {aiRequests.map((r) => (
            <Row
              key={r.id}
              to="/requests/ai/$id"
              params={{ id: r.id }}
              name={r.name}
              about="A request for an AI tool"
            />
          ))}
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
      {renewals.total > 0 && <Renewals {...renewals} />}
      {appsWithoutOwner.total > 0 && (
        <LinkGroup title={`Apps that need an owner (${appsWithoutOwner.total})`}>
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
      {artifactsWithoutOwner.total > 0 && (
        <LinkGroup title={`Artifacts with no owner (${artifactsWithoutOwner.total})`}>
          {artifactsWithoutOwner.first.map((a) => (
            <Row key={a.id} to="/artifacts/$id" params={{ id: a.id }} name={a.name} />
          ))}
          {artifactsWithoutOwner.total > artifactsWithoutOwner.first.length && (
            <Row to="/artifacts" name="See all artifacts" />
          )}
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

const SOME = 5;
/** What's overdue comes first, because the soonest date is at the top. */
function Renewals({ total, first }: OverviewData["renewals"]) {
  const [all, setAll] = useState(false);
  const overdue = first.filter((r) => r.renewalDate < today()).length;
  return (
    <>
      <LinkGroup title={`Renewing in the next 90 days (${total}${overdue ? `, ${overdue} overdue` : ""})`}>
        {(all ? first : first.slice(0, SOME)).map((r) => (
          <RenewalRow key={r.id} renewal={r} />
        ))}
      </LinkGroup>
      {!all && first.length > SOME && (
        <button type="button" className="btn self-start" onClick={() => setAll(true)}>
          Show all renewals
        </button>
      )}
      {all && total > first.length && (
        <p className="small muted px-1">
          These are the first {first.length}. Download the list of systems to see the rest.
        </p>
      )}
    </>
  );
}

function RenewalRow({ renewal: { id, name, kind, renewalDate, noticeDays, vendor } }: { renewal: Renewal }) {
  const overdue = renewalDate < today();
  const notice = !overdue && noticeDays ? noticeBy(renewalDate, noticeDays) : null;
  return (
    <li className="flex flex-wrap items-center border-b border-(--line) last:border-0">
      <Link to={KIND_PATH[kind]} params={{ id }} className="finding-row min-w-0 flex-[1_1_220px]">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold [overflow-wrap:anywhere]">{name}</span>
          <span className="small muted">
            {overdue ? (
              <strong className="font-semibold">Overdue since {formatPlainDay(renewalDate)}</strong>
            ) : (
              `Renews ${formatPlainDay(renewalDate)}`
            )}
            {notice &&
              (notice < today()
                ? ". The time to give notice has passed"
                : `. Give notice by ${formatPlainDay(notice)}`)}
          </span>
        </span>
      </Link>
      {vendor && <VendorLink vendor={vendor} />}
    </li>
  );
}

/** Straight to whoever to write to or call, or to the vendor's page when nobody is named there yet. */
function VendorLink({ vendor }: { vendor: NonNullable<Renewal["vendor"]> }) {
  const { contactName, contactEmail, contactPhone } = vendor;
  const who = contactName ?? vendor.name;
  const look = "px-4 py-3 max-w-full [overflow-wrap:anywhere]";
  if (contactEmail) {
    return (
      <a href={`mailto:${contactEmail}`} className={look}>
        Email {who}
      </a>
    );
  }
  if (contactPhone) {
    return (
      <a href={phoneLink(contactPhone)} className={look}>
        Call {who}
      </a>
    );
  }
  return (
    <Link to="/vendors/$id" params={{ id: vendor.id }} className={look}>
      {who}
    </Link>
  );
}

/** What a new organization still has to do. Gone once it's done, or when an admin puts it away. */
function Checklist({ steps, withoutOwner }: GettingStarted) {
  const dismiss = useMutation({
    mutationFn: api.dismissGettingStarted,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queries.gettingStarted.queryKey }),
  });
  const list: { done: boolean; title: string; about: string; links: [LinkProps["to"], string][] }[] = [
    {
      done: steps.systems,
      title: "Add your systems",
      about: "Tick well-known ones, or bring in a list you already keep.",
      links: [
        ["/systems/well-known", "Pick from a list"],
        ["/import", "Import"],
      ],
    },
    {
      done: steps.owners,
      title: "Name an owner for each one",
      about: withoutOwner
        ? `${plural(withoutOwner, "has", "have")} no owner yet. Owners keep the details right and post updates.`
        : "Owners keep the details right and post updates.",
      links: [["/systems", "See systems"]],
    },
    {
      done: steps.team,
      title: "Invite your team",
      about: "Everyone can look up a system and find out who to ask.",
      links: [["/members", "Invite people"]],
    },
  ];
  return (
    <section className="card flex flex-col gap-2 p-5" aria-labelledby="getting-started">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="getting-started" className="flex-[1_1_180px]">
          Getting started
        </h2>
        <button type="button" className="btn" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
          Hide this
        </button>
      </div>
      {dismiss.error && <Alert>{dismiss.error.message}</Alert>}
      <ul>
        {list.map(({ done, title, about, links }) => (
          <li key={title} className="flex flex-wrap items-center gap-3 border-t border-(--line) py-3 last:pb-0">
            <span className={done ? "text-(--ok)" : "muted"}>
              <Icon name={done ? "ok" : "none"} size={20} />
            </span>
            <div className="min-w-0 flex-[1_1_200px]">
              <div className="font-semibold">
                {title}
                {done && <span className="muted font-normal"> (done)</span>}
              </div>
              {!done && <div className="small muted">{about}</div>}
            </div>
            {!done && (
              <div className="flex flex-wrap gap-2">
                {links.map(([to, label]) => (
                  <Link key={label} to={to} className="btn">
                    {label}
                  </Link>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** On phones, where the bar has no room for everything. */
export function More() {
  const { org } = useMe();
  const signOut = useSignOut();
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
      <button type="button" className="btn self-start" onClick={signOut}>
        Sign out
      </button>
    </>
  );
}
