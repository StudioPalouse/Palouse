import type {
  AppDetails,
  Approval,
  ApprovalDetail,
  ApprovalRef,
  ApprovalState,
  DecideApprovalInput,
} from "@palouse/schemas";
import { Alert, Icon, type IconName, TextArea } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ApiError, api, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, formatMoment, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { RuleResults } from "./findings.tsx";
import { SystemApprovalList } from "./system-approvals.tsx";
import { WaiverList } from "./waivers.tsx";

/** The app, its scans and the counts in the menu all depend on what was decided. */
const refresh = () => queryClient.invalidateQueries();
const readAgain = (error: Error) => {
  if (error instanceof ApiError && error.status === 409) return refresh();
};

const STATE: Record<ApprovalState, [tone: string, icon: IconName, label: string]> = {
  waiting: ["medium", "wait", "Needs a decision"],
  approved: ["ok", "ok", "Approved"],
  declined: ["critical", "block", "Declined"],
  withdrawn: ["muted", "none", "Withdrawn"],
  outdated: ["muted", "none", "Out of date"],
  expired: ["muted", "none", "Expired"],
};
function State({ state }: { state: ApprovalState }) {
  const [tone, icon, label] = STATE[state];
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={14} />
      {label}
    </span>
  );
}
const what = (a: Approval) =>
  a.details
    ? "address and details"
    : `${a.pull === null ? "" : `Pull request #${a.pull}, `}${a.uploaded ? "uploaded code" : `commit ${a.code.slice(0, 7)}`}`;

/** What stands in for the code of an app without a source. */
function Details({ details: d }: { details: AppDetails }) {
  return (
    <>
      <dt>Address</dt>
      <dd className="[overflow-wrap:anywhere]">{d.deployedUrl ?? "None"}</dd>
      <dt>Systems</dt>
      <dd className="[overflow-wrap:anywhere]">
        {d.systems.length
          ? d.systems.map((s) => (
              <span key={s.name} className="block">
                {s.name}, {CLASS_LABEL[s.classification].toLowerCase()}
              </span>
            ))
          : "None"}
      </dd>
    </>
  );
}

function List({ title, approvals }: { title: string; approvals: Approval[] }) {
  if (!approvals.length) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1">
        {title} ({approvals.length})
      </h2>
      <ul className="card overflow-hidden" aria-label={title}>
        {approvals.map((a) => (
          <li key={a.id} className="border-b border-(--line) last:border-0">
            <Link to="/approvals/$id" params={{ id: a.id }} className="finding-row flex-wrap">
              <span className="flex min-w-0 flex-[1_1_220px] flex-col">
                <span className="font-semibold [overflow-wrap:anywhere]">{a.app.name}</span>
                <span className="small muted [overflow-wrap:anywhere]">
                  {TIER_LABEL[a.riskTier]}, {what(a)}
                </span>
                <span className="small muted [overflow-wrap:anywhere]">
                  {a.isYours ? "You" : a.requestedBy} asked on {formatMoment(a.createdAt)}
                </span>
              </span>
              <State state={a.state} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "2 releases, 1 finding and 1 system are" */
function waitingText(releases: number, findings: number, systems: number) {
  const parts = [
    releases && plural(releases, "release"),
    findings && plural(findings, "finding"),
    systems && plural(systems, "system"),
  ].filter((part) => part !== 0);
  const list = [parts.slice(0, -1).join(", "), parts.at(-1)].filter(Boolean).join(" and ");
  return `${list} ${releases + findings + systems === 1 ? "is" : "are"}`;
}

export function Approvals() {
  const { data } = useSuspenseQuery(queries.approvals);
  const { data: waivers } = useSuspenseQuery(queries.waivers);
  const { data: systems } = useSuspenseQuery(queries.systemApprovals);
  const open = systems
    .filter((s) => s.state === "waiting" || s.state === "reason")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const toUse = open.filter((s) => s.waitsForYou).length;
  const about = waivers.filter((w) => w.state === "waiting").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const count = about.filter((w) => w.waitsForYou).length;
  const { org } = useMe();
  // Whoever waited longest comes first.
  const waiting = data.filter((a) => a.state === "waiting").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const yours = waiting.filter((a) => a.waitsForYou);
  return (
    <>
      <PageHeader
        title="Approvals"
        sub={
          org.role === "member"
            ? "What you asked a reviewer to approve."
            : yours.length + count + toUse
              ? `${waitingText(yours.length, count, toUse)} waiting for you.`
              : "Nothing is waiting for you."
        }
      />
      {data.length === 0 && about.length === 0 && systems.length === 0 && (
        <p className="card max-w-[70ch] p-5">
          Nobody has asked for an approval yet. When the release rules want a person to look at an app, its owner asks
          for one on the app's page.
        </p>
      )}
      <List title="Waiting for you" approvals={yours} />
      <WaiverList title="Findings waiting for you" waivers={about.filter((w) => w.waitsForYou)} />
      <SystemApprovalList title="Systems waiting for you" approvals={open.filter((s) => s.waitsForYou)} />
      <List title="Waiting for someone else" approvals={waiting.filter((a) => !a.waitsForYou)} />
      <WaiverList title="Findings waiting for someone else" waivers={about.filter((w) => !w.waitsForYou)} />
      <SystemApprovalList title="Systems waiting for someone else" approvals={open.filter((s) => !s.waitsForYou)} />
      <List
        title="Earlier"
        approvals={data.filter((a) => a.state !== "waiting").sort((a, b) => b.createdAt.localeCompare(a.createdAt))}
      />
      <SystemApprovalList title="Systems decided earlier" approvals={systems.filter((s) => !open.includes(s))} />
    </>
  );
}

export function ApprovalPage() {
  const { id } = useParams({ from: "/shell/approvals/$id" });
  const { data: a } = useSuspenseQuery(queries.approval(id));
  const withdraw = useMutation({
    mutationFn: () => api.withdrawApproval(id),
    onSuccess: refresh,
    onError: readAgain,
  });
  const given = a.decisions.filter((d) => d.decision === "approve").length;
  const needed = a.release?.approvals ?? 0;
  return (
    <>
      <PageHeader
        back={<Back to="/approvals">Approvals</Back>}
        title={a.app.name}
        sub={`${a.isYours ? "You" : a.requestedBy} asked for approval on ${formatMoment(a.createdAt)}. ${TIER_LABEL[a.riskTier]}.`}
      >
        {a.canWithdraw && (
          <button type="button" className="btn" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
            Withdraw
          </button>
        )}
      </PageHeader>
      {withdraw.error && <Alert>{withdraw.error.message}</Alert>}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3 p-5" aria-live="polite">
            <div>
              <State state={a.state} />
            </div>
            <p className="max-w-[70ch]">{explain(a)}</p>
            {a.note && <p className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">“{a.note}”</p>}
            {a.state === "waiting" && needed > 1 && (
              <p>
                {given} of {needed} approvals so far.
              </p>
            )}
            {a.state === "waiting" && a.alone && (
              <p className="max-w-[70ch]">
                Nobody else here can approve it. An admin can invite a second reviewer, or let people approve their own
                releases in the organization's settings.
              </p>
            )}
          </section>
          {(a.state === "waiting" || a.state === "approved") && (
            <section className="card flex flex-col gap-3 p-5">
              <h2>Checks</h2>
              {a.details ? (
                <>
                  <p className="max-w-[70ch]">
                    Palouse hasn't seen this app's code, so the release rules can only look at what it found at the
                    address. Read what the app does and which systems it uses before you decide.
                  </p>
                  {a.release && <RuleResults checks={a.release.checks} />}
                </>
              ) : a.release ? (
                <RuleResults checks={a.release.checks} all />
              ) : (
                <p>A newer scan is still running. The result shows here when it's done.</p>
              )}
              {a.scanId && (
                <Link
                  to="/scans/$id"
                  params={{ id: a.scanId }}
                  className="inline-flex min-h-6 items-center self-start underline"
                >
                  See the scan
                </Link>
              )}
            </section>
          )}
          <Changed approval={a} />
          {a.waitsForYou && a.release && <Decide approval={a} />}
          {a.decisions.length > 0 && (
            <section className="card flex flex-col gap-3 p-5">
              <h2>Decisions</h2>
              <ul className="flex flex-col gap-3">
                {a.decisions.map((d) => (
                  <li key={d.id} className="flex flex-col gap-0.5">
                    <span className="[overflow-wrap:anywhere]">
                      <strong className="font-semibold">{d.by}</strong>{" "}
                      {d.decision === "approve" ? "approved it" : "declined it"}
                      {d.self && ", and had asked for it too"}
                    </span>
                    {d.note && <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{d.note}”</span>}
                    <time className="small muted" dateTime={d.at}>
                      {formatMoment(d.at)}
                    </time>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="card flex flex-col gap-3.5 p-5">
          <h2>What would be released</h2>
          <dl className="facts">
            <dt>App</dt>
            <dd>
              <Link to="/apps/$id" params={{ id: a.app.id }}>
                {a.app.name}
              </Link>
            </dd>
            {a.pull !== null && (
              <>
                <dt>Pull request</dt>
                <dd>
                  {a.repoUrl ? (
                    <a href={`${a.repoUrl}/pull/${a.pull}`} target="_blank" rel="noreferrer">
                      #{a.pull}
                    </a>
                  ) : (
                    `#${a.pull}`
                  )}
                </dd>
              </>
            )}
            {a.details ? (
              <Details details={a.details} />
            ) : (
              <>
                <dt>{a.uploaded ? "SHA-256" : "Commit"}</dt>
                <dd className="[overflow-wrap:anywhere]">
                  {a.repoUrl && !a.uploaded ? (
                    <a href={`${a.repoUrl}/commit/${a.code}`} target="_blank" rel="noreferrer">
                      <code>{a.code.slice(0, 7)}</code>
                    </a>
                  ) : (
                    <code>{a.code}</code>
                  )}
                </dd>
              </>
            )}
          </dl>
          <p className="small muted">
            {a.details
              ? "The approval only counts for this address and these systems. A change to them, or adding the code, needs a new one."
              : "The approval only counts for this code. New code needs a new one."}
          </p>
        </aside>
      </div>
    </>
  );
}

function explain(a: ApprovalDetail): string {
  switch (a.state) {
    case "waiting":
      if (a.waitsForYou) return "Look at the checks and what changed, then approve or decline it below.";
      if (a.cannot === "yours") return "You asked for this, so someone else has to decide.";
      if (a.cannot === "decided") return "You approved it. Someone else has to approve it too.";
      return "The reviewers and admins were told. You'll hear when one of them decides.";
    case "approved":
      return a.expiresAt
        ? `${a.details ? "This app" : "This code"} can be released until ${formatMoment(a.expiresAt)}.`
        : `${a.details ? "This app" : "This code"} can be released.`;
    case "declined":
      return a.isYours
        ? a.details
          ? "Read why below. Fix it, then ask again."
          : "Read why below. Fix it, scan the new code, then ask again."
        : "It can't be released unless a later request is approved.";
    case "withdrawn":
      return "Whoever asked took it back before it was decided.";
    case "outdated":
      return `${a.details ? "The app's address, systems or risk tier changed since, or it has code now." : "The code, the risk tier or the repo changed since."} Ask again on the app's page if you still need it.`;
    case "expired":
      return "The approval ran out. Ask again on the app's page if you still need it.";
  }
}

function Changed({ approval: a }: { approval: ApprovalDetail }) {
  if (a.state !== "waiting" && a.state !== "approved") return null;
  return (
    <section className="card flex flex-col gap-3 p-5">
      <h2>What changed since the last approval</h2>
      {a.previous ? (
        <>
          <p className="max-w-[70ch]">
            The last one was on {formatMoment(a.previous.at)}.{" "}
            {a.previous.found
              ? `${plural(a.previous.found, "open finding")} in the app ${a.previous.found === 1 ? "is" : "are"} newer than that.`
              : "No open finding in the app is newer than that."}
          </p>
          {a.previous.details && (
            <>
              <p>It was approved with:</p>
              <dl className="facts">
                <Details details={a.previous.details} />
              </dl>
            </>
          )}
          {a.repoUrl && !a.uploaded && (
            <a
              href={`${a.repoUrl}/compare/${a.previous.code}...${a.code}`}
              target="_blank"
              rel="noreferrer"
              className="btn self-start"
            >
              Compare the code on GitHub
            </a>
          )}
        </>
      ) : (
        <p>Nobody approved a release of this app before.</p>
      )}
    </section>
  );
}

function Decide({ approval: a }: { approval: ApprovalDetail }) {
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const send = useMutation({
    mutationFn: (decision: DecideApprovalInput["decision"]) => api.decideApproval(a.id, { decision, note }),
    onSuccess: refresh,
    onError: readAgain,
  });
  const blocked = a.release?.outcome !== "needs_approval";
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="decision">
      <h2 id="decision">Your decision</h2>
      {a.isYours && <p>You asked for this yourself. The record will say so.</p>}
      {blocked && <p>The release rules don't allow it right now, so you can only decline it.</p>}
      <TextArea
        label="Note"
        hint={`Required if you decline. ${a.isYours ? "It's kept with the request." : `${a.requestedBy} will read it.`}`}
        error={missing ? "Say why, so they know what to change" : undefined}
        rows={3}
        maxLength={1_000}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
          setMissing(false);
        }}
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      {a.riskTier === "business-critical" && !blocked && (
        <p className="small muted">
          If you signed in more than 15 minutes ago, we'll ask for a code before you approve.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!blocked && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={send.isPending}
            onClick={() => send.mutate("approve")}
          >
            Approve {a.details ? "this app" : a.uploaded ? "this code" : `commit ${a.code.slice(0, 7)}`}
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={send.isPending}
          onClick={() => (note.trim() ? send.mutate("decline") : setMissing(true))}
        >
          Decline
        </button>
      </div>
    </section>
  );
}

/** Where the approval of some code stands, or the form to ask for one. */
export function AskApproval({
  appId,
  scanId,
  approval,
  needed,
}: {
  appId: string;
  /** Null for an app with no source, which is approved for its address and details. */
  scanId: string | null;
  approval: ApprovalRef | null;
  /** The release rules want a person to approve it. */
  needed: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const ask = useMutation({
    mutationFn: (note: string) => api.askApproval(appId, { ...(scanId ? { scanId } : {}), note }),
    onSuccess: async () => {
      setAsking(false);
      await refresh();
    },
    onError: readAgain,
  });
  const to = (text: ReactNode) => (
    <Link to="/approvals/$id" params={{ id: approval?.id ?? "" }} className="btn self-start">
      {text}
    </Link>
  );
  if (approval?.state === "waiting") return to("See the approval request");
  if (!needed) {
    return approval ? (
      <>
        {approval.expiresAt && (
          <p>
            The approval lasts until {formatMoment(approval.expiresAt)}, or until{" "}
            {scanId ? "new code" : "its address or systems change"}.
          </p>
        )}
        {to("See who approved it")}
      </>
    ) : null;
  }
  if (!asking) {
    return (
      <button type="button" className="btn btn-primary self-start" onClick={() => setAsking(true)}>
        Ask for approval
      </button>
    );
  }
  return (
    <form
      className="flex flex-col gap-3 border-t border-(--line) pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        ask.mutate(String(new FormData(e.currentTarget).get("note") ?? ""));
      }}
    >
      <TextArea
        label="Note for the reviewer"
        hint="Optional. Say what changed and what to look at."
        name="note"
        rows={3}
        maxLength={1_000}
      />
      {ask.error && <Alert>{ask.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={ask.isPending}>
          Send request
        </button>
        <button type="button" className="btn" onClick={() => setAsking(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** For the apps page, when there are no modules and so no home page that lists what waits. */
export function WaitingApprovals({
  releases,
  findings,
  systems,
}: {
  releases: number;
  findings: number;
  systems: number;
}) {
  if (!releases && !findings && !systems) return null;
  return (
    <section className="card flex flex-wrap items-center gap-3 p-4">
      <p className="flex-[1_1_200px]">{waitingText(releases, findings, systems)} waiting for you.</p>
      <Link to="/approvals" className="btn">
        See approvals
      </Link>
    </section>
  );
}
