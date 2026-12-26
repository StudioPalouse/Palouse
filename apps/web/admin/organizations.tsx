import type { Customer, CustomerChange, CustomerDetail, MemberChange } from "@palouse/schemas";
import { Alert, Icon, type IconName, Loading, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useState } from "react";
import { queryClient } from "../src/api.ts";
import { formatDay, formatMoment, plural, ROLE_LABEL } from "../src/format.ts";
import { ActionList } from "./activity.tsx";
import { api, queries } from "./api.ts";
import { Go, PageHeader, Section } from "./layout.tsx";

function Pill({ tone, icon, children }: { tone: string; icon: IconName; children: ReactNode }) {
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={14} />
      {children}
    </span>
  );
}
const STATE: Record<Customer["state"], ReactNode> = {
  active: (
    <Pill tone="ok" icon="ok">
      Active
    </Pill>
  ),
  suspended: (
    <Pill tone="medium" icon="wait">
      Suspended
    </Pill>
  ),
  deleted: (
    <Pill tone="muted" icon="block">
      Deleted
    </Pill>
  ),
};
const signedIn = (at: string | null) => (at ? `Last sign-in ${formatDay(at)}` : "Nobody has signed in");

function Figure({ label, value, note }: { label: string; value: number; note: ReactNode }) {
  return (
    <div className="card flex flex-col px-4 py-3">
      <dt className="small muted">{label}</dt>
      <dd className="text-[26px] leading-8 font-semibold tabular-nums">{value.toLocaleString("en-US")}</dd>
      <dd className="small muted">{note}</dd>
    </div>
  );
}

export function Organizations() {
  const [search, setSearch] = useState("");
  const { data, error } = useQuery(queries.customers(search.trim()));
  return (
    <>
      <PageHeader title="Organizations" sub="Everyone on the hosted Palouse, newest first." />
      {error && <Alert>{error.message}</Alert>}
      {data ? (
        <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Totals">
          <Figure
            label="Active organizations"
            value={data.totals.active}
            note={`${data.totals.recent} new in 30 days, ${data.totals.suspended} suspended`}
          />
          <Figure label="People" value={data.totals.people} note="In organizations that aren't deleted" />
          <Figure
            label="Scans in 7 days"
            value={data.totals.scans}
            note={
              data.totals.failedScans ? <span className="danger">{data.totals.failedScans} failed</span> : "None failed"
            }
          />
          <Figure
            label="Scans waiting"
            value={data.totals.waiting}
            note={data.totals.waitingSince ? `Since ${formatMoment(data.totals.waitingSince)}` : "None in the queue"}
          />
        </dl>
      ) : (
        !error && <Loading />
      )}
      <TextField
        label="Search"
        type="search"
        hint="By name, email domain or someone's email address"
        value={search}
        maxLength={200}
        onChange={(e) => setSearch(e.target.value)}
      />
      {data && (
        <>
          {data.customers.length ? (
            <ul className="card overflow-hidden" aria-label="Organizations">
              {data.customers.map((c) => (
                <li key={c.id} className="border-b border-(--line) last:border-0">
                  <Go to="/organizations/$id" params={{ id: c.id }} className="finding-row flex-wrap">
                    <span className="flex min-w-0 flex-[1_1_220px] flex-col">
                      <span className="font-semibold [overflow-wrap:anywhere]">{c.name}</span>
                      <span className="small muted [overflow-wrap:anywhere]">{c.domain ?? "No email domain"}</span>
                    </span>
                    <span className="flex flex-[1_1_220px] flex-col">
                      <span>
                        {plural(c.people, "person", "people")}, {plural(c.apps, "app")}
                      </span>
                      <span className="small muted">
                        {plural(c.scans, "scan")} in 30 days
                        {c.failedScans > 0 && <span className="danger">, {c.failedScans} failed</span>}
                      </span>
                    </span>
                    <span className="flex flex-[1_1_180px] flex-col">
                      <span>Joined {formatDay(c.createdAt)}</span>
                      <span className="small muted">{signedIn(c.lastSignInAt)}</span>
                    </span>
                    <span className="lg:w-[120px]">{STATE[c.state]}</span>
                  </Go>
                </li>
              ))}
            </ul>
          ) : (
            <p className="card muted p-5">
              {search.trim() ? "No organization matches that. Try part of the name." : "Nobody has signed up yet."}
            </p>
          )}
          {data.matching > data.customers.length && (
            <p className="small px-1">
              These are the newest {data.customers.length} of {data.matching}. Search to find the others.
            </p>
          )}
        </>
      )}
    </>
  );
}

/** A button that explains what it does and asks why, before anything happens. */
function Act({
  label,
  explain,
  danger,
  run,
}: {
  label: string;
  explain: string;
  danger?: boolean;
  run: (reason: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const act = useMutation({
    mutationFn: run,
    onSuccess: () => setOpen(false),
    onSettled: () => queryClient.invalidateQueries(),
  });
  if (!open) {
    return (
      <button
        type="button"
        className={`btn ${danger ? "danger" : ""}`}
        onClick={() => {
          act.reset();
          setOpen(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <form
      className="flex basis-full flex-col gap-3 rounded-(--radius-control) border border-(--line) p-4"
      aria-label={label}
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        act.mutate(String(new FormData(e.currentTarget).get("reason")));
      }}
    >
      <p>{explain}</p>
      <TextField
        label="Why"
        name="reason"
        maxLength={500}
        hint="Kept in our activity, not shown to the customer"
        autoComplete="off"
        required
      />
      {act.error && <Alert>{act.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={`btn ${danger ? "danger" : "btn-primary"}`} disabled={act.isPending}>
          {label}
        </button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const SCAN: Record<CustomerDetail["recentScans"][number]["status"], [string, IconName, string]> = {
  queued: ["muted", "wait", "Waiting"],
  running: ["muted", "wait", "Running"],
  done: ["ok", "ok", "Finished"],
  failed: ["critical", "warn", "Failed"],
};

export function OrganizationDetail() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { data: org, error } = useQuery(queries.customer(id));
  const back = (
    <Go to="/" className="small inline-flex min-h-6 items-center gap-1">
      <Icon name="back" size={13} />
      Organizations
    </Go>
  );
  if (!org) {
    return (
      <>
        <PageHeader back={back} title="Organization" sub="" />
        {error ? <Alert>{error.message}</Alert> : <Loading />}
      </>
    );
  }
  const change = (change: CustomerChange["change"]) => (reason: string) => api.changeCustomer(id, { change, reason });
  const help = (memberId: string, change: MemberChange["change"]) => (reason: string) =>
    api.changeMember(id, memberId, { change, reason });
  return (
    <>
      <PageHeader back={back} title={org.name} sub={org.domain ?? "No email domain"}>
        {STATE[org.state]}
      </PageHeader>
      <section className="card flex flex-col gap-4 p-5" aria-label="About">
        <dl className="facts">
          <dt>Joined</dt>
          <dd>{formatMoment(org.createdAt)}</dd>
          <dt>Set-up</dt>
          <dd>{org.onboarded ? "Finished" : "An admin hasn't finished it"}</dd>
          <dt>Address</dt>
          <dd>/{org.slug}</dd>
          <dt>Two-step</dt>
          <dd>{org.requireTwoStep ? "Required for everyone" : "Required for admins and reviewers"}</dd>
          <dt>Apps</dt>
          <dd>{org.apps}</dd>
          <dt>Scans</dt>
          <dd>
            {org.scans} in 30 days, {org.failedScans} failed
          </dd>
          {org.suspendedAt && (
            <>
              <dt>Suspended</dt>
              <dd>{formatMoment(org.suspendedAt)}</dd>
            </>
          )}
          {org.deletedAt && org.erasedOn && (
            <>
              <dt>Deleted</dt>
              <dd>
                {formatMoment(org.deletedAt)}. Erased after {formatDay(org.erasedOn)}.
              </dd>
            </>
          )}
        </dl>
        <div className="flex flex-wrap gap-2">
          {org.state === "deleted" ? (
            <Act
              label="Restore"
              explain="First check who's asking, some other way than email. Everyone who was in it can open it again. An admin has to connect GitHub again."
              run={change("restore")}
            />
          ) : (
            <>
              {org.state === "suspended" ? (
                <Act
                  label="Open again"
                  explain="Everyone in it can open it again. Scans that were stopped have to be started again."
                  run={change("resume")}
                />
              ) : (
                <Act
                  label="Suspend"
                  explain="Nobody in it can open it, and its scans stop. Nothing is erased, and you can open it again."
                  danger
                  run={change("suspend")}
                />
              )}
              {org.domain && (
                <Act
                  label="Release domain"
                  explain={`For when the wrong person signed up first for a company. The next person to sign up from ${org.domain} creates a new organization and becomes its admin. Check who's asking, some other way than email.`}
                  danger
                  run={change("release_domain")}
                />
              )}
            </>
          )}
        </div>
      </section>
      <Section title="People" empty={!org.members.length && "Nobody is in this organization."}>
        <ul>
          {org.members.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-3 border-t border-(--line) px-4 py-3">
              <div className="min-w-0 flex-[1_1_240px]">
                <div className="font-semibold [overflow-wrap:anywhere]">{m.name}</div>
                <div className="small muted [overflow-wrap:anywhere]">{m.email}</div>
              </div>
              <div className="flex-[1_1_200px]">
                <div>
                  {ROLE_LABEL[m.role]}, two-step sign-in {m.twoStep ? "on" : "off"}
                </div>
                <div className="small muted">
                  {m.lastSignInAt ? `Last sign-in ${formatDay(m.lastSignInAt)}` : "No sign-ins yet"}
                </div>
              </div>
              {m.twoStep && (
                <Act
                  label="Reset two-step"
                  explain={`For when ${m.name} lost their phone and backup codes. Check it's them, some other way than email. This signs them out, ends their API tokens, and they set it up again. We'll email them.`}
                  danger
                  run={help(m.id, "reset_two_step")}
                />
              )}
              <Act
                label="Sign out everywhere"
                explain={`Ends every session and API token ${m.name} has. They can sign in again with their password.`}
                run={help(m.id, "sign_out")}
              />
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Recent scans" empty={!org.recentScans.length && "No scans yet."}>
        <ul>
          {org.recentScans.map((s) => {
            const [tone, icon, label] = SCAN[s.status];
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-3 border-t border-(--line) px-4 py-3">
                <span className="w-[104px]">
                  <Pill tone={tone} icon={icon}>
                    {label}
                  </Pill>
                </span>
                <span className="flex min-w-0 flex-[1_1_220px] flex-col">
                  <span>
                    {formatMoment(s.createdAt)}
                    {s.startedAt && s.finishedAt && (
                      <span className="muted">, took {took(s.startedAt, s.finishedAt)}</span>
                    )}
                  </span>
                  {s.error && <span className="small muted [overflow-wrap:anywhere]">{s.error}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title="What we changed" empty={!org.actions.length && "Staff haven't changed anything here."}>
        <ActionList actions={org.actions} />
      </Section>
    </>
  );
}
function took(from: string, to: string) {
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  return seconds < 90 ? plural(seconds, "second") : plural(Math.round(seconds / 60), "minute");
}
