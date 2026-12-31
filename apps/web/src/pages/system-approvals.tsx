import type {
  DecideApprovalInput,
  System,
  SystemApproval,
  SystemApprovalDetail,
  SystemApprovalState,
  SystemNeed,
} from "@palouse/schemas";
import { Alert, Icon, type IconName, TextArea } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError, api, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, formatMoment, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";

/** The app, the release rules and the counts in the menu all depend on what was decided. */
const refresh = () => queryClient.invalidateQueries();
const readAgain = (error: Error) => {
  if (error instanceof ApiError && error.status === 409) return refresh();
};

const STATE: Record<SystemApprovalState, [tone: string, icon: IconName, label: string]> = {
  reason: ["medium", "warn", "Needs a reason"],
  waiting: ["medium", "wait", "Needs a decision"],
  approved: ["ok", "ok", "Approved"],
  declined: ["critical", "block", "Declined"],
  withdrawn: ["muted", "none", "Withdrawn"],
  ended: ["muted", "none", "Ended"],
};
function State({ state }: { state: SystemApprovalState }) {
  const [tone, icon, label] = STATE[state];
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={14} />
      {label}
    </span>
  );
}

export function SystemApprovalList({ title, approvals }: { title: string; approvals: SystemApproval[] }) {
  if (!approvals.length) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1">
        {title} ({approvals.length})
      </h2>
      <ul className="card overflow-hidden" aria-label={title}>
        {approvals.map((a) => (
          <li key={a.id} className="border-b border-(--line) last:border-0">
            <Link to="/approvals/systems/$id" params={{ id: a.id }} className="finding-row flex-wrap">
              <span className="flex min-w-0 flex-[1_1_220px] flex-col">
                <span className="font-semibold [overflow-wrap:anywhere]">
                  {a.system.name} in {a.app.name}
                </span>
                <span className="small muted [overflow-wrap:anywhere]">
                  {a.classification ? `${CLASS_LABEL[a.classification]} data` : "Found in the code"},{" "}
                  {TIER_LABEL[a.riskTier].toLowerCase()} app
                </span>
                <span className="small muted [overflow-wrap:anywhere]">
                  {a.requestedAt
                    ? `${a.isYours ? "You" : a.requestedBy} asked on ${formatMoment(a.requestedAt)}`
                    : `Started on ${formatMoment(a.createdAt)}`}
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

const NEED: Record<SystemNeed["state"], [text: string, link: string]> = {
  reason: ["It needs approval, and nobody has said yet why the app uses it.", "Ask for approval"],
  waiting: ["Waiting for a reviewer or an admin to approve it.", "See the request"],
  approved: ["Approved for this app.", "See the approval"],
  declined: ["A reviewer declined it.", "Read why"],
  withdrawn: ["It isn't approved anymore.", "Read why"],
};
/** Where an app stands with one of its systems. */
export function NeedLine({ need, name, seen = false }: { need: SystemNeed | null; name: string; seen?: boolean }) {
  if (!need) return null;
  const [text, link] = NEED[need.state];
  const tone = need.state === "approved" ? "ok" : need.state === "declined" ? "critical" : "medium";
  return (
    <div className="flex flex-col items-start">
      <p className="small flex gap-1.5">
        <span className={`pt-0.5 text-(--${tone})`}>
          <Icon name={need.state === "approved" ? "ok" : need.state === "declined" ? "block" : "warn"} size={14} />
        </span>
        <span>
          {seen && need.state === "reason"
            ? "It needs approval. If the app uses it, add it here first, then say why."
            : text}
        </span>
      </p>
      {need.id && !(seen && need.state === "reason") && (
        <Link
          to="/approvals/systems/$id"
          params={{ id: need.id }}
          aria-label={`${link}: ${name}`}
          className="small inline-flex min-h-6 items-center"
        >
          {link}
        </Link>
      )}
    </div>
  );
}

/** Whether apps need a yes to use a system, and the switch for admins. */
export function NeedsApproval({ system }: { system: Pick<System, "id" | "name" | "approval"> }) {
  const { org } = useMe();
  const [editing, setEditing] = useState(false);
  const { needed, note } = system.approval;
  const isAdmin = org.role === "admin";
  if (!needed && !isAdmin) return null;
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <p>
        {needed
          ? "Every app that uses it needs a reason, and a yes from a reviewer or an admin."
          : "Apps can use it without asking anyone."}
      </p>
      {needed && note && (
        <div className="w-full">
          <p className="small muted">What to say when asking</p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note}</p>
        </div>
      )}
      {isAdmin &&
        (editing ? (
          <Switch system={system} close={() => setEditing(false)} />
        ) : (
          <button
            type="button"
            className="btn"
            aria-label={needed ? `Change approval for ${system.name}` : `Require approval for ${system.name}`}
            onClick={() => setEditing(true)}
          >
            {needed ? "Change" : "Require approval"}
          </button>
        ))}
    </div>
  );
}

function Switch({ system, close }: { system: Pick<System, "id" | "name" | "approval">; close: () => void }) {
  const { needed, note } = system.approval;
  // Read again each time, so the number is right when someone decides.
  const reach = useQuery({ ...queries.systemApprovalReach(system.id), enabled: !needed, staleTime: 0, gcTime: 0 });
  const save = useMutation({
    mutationFn: (input: { needed: boolean; note: string }) => api.setSystemNeedsApproval(system.id, input),
    onSuccess: async () => {
      await refresh();
      close();
    },
  });
  const apps = reach.data?.apps;
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ needed: true, note: String(new FormData(e.currentTarget).get("note")) });
      }}
    >
      {!needed && (
        <p role="status">
          {apps === undefined
            ? "Counting the apps that use it."
            : apps === 0
              ? "No apps in use have it yet, so nobody is asked now."
              : `${plural(apps, "app")} ${apps === 1 ? "uses" : "use"} it. ${apps === 1 ? "Its owner" : "Each owner"} is asked for a reason, and until someone approves it, the release rules warn about the app or block it.`}
        </p>
      )}
      <TextArea
        label="What to say when asking"
        name="note"
        hint="Optional. Such as: Say which records the app reads and why."
        rows={3}
        maxLength={500}
        defaultValue={note}
      />
      {needed && (
        <p className="small muted">If you turn it off, answers that people gave stay for if you turn it on.</p>
      )}
      {(save.error ?? reach.error) && <Alert>{(save.error ?? reach.error)?.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending || (!needed && apps === undefined)}>
          {needed ? "Save" : "Turn on"}
        </button>
        {needed && (
          <button
            type="button"
            className="btn"
            disabled={save.isPending}
            onClick={() => save.mutate({ needed: false, note })}
          >
            Turn off
          </button>
        )}
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function SystemApprovalPage() {
  const { id } = useParams({ from: "/shell/approvals/systems/$id" });
  const { data: a } = useSuspenseQuery(queries.systemApproval(id));
  return (
    <>
      <PageHeader
        back={<Back to="/approvals">Approvals</Back>}
        title={`${a.system.name} in ${a.app.name}`}
        sub="Whether this app may use this system."
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3 p-5" aria-live="polite">
            <div>
              <State state={a.state} />
            </div>
            <p className="max-w-[70ch]">{explain(a)}</p>
            <Said approval={a} />
            {(a.state === "waiting" || a.state === "reason") && a.alone && (
              <p className="max-w-[70ch]">
                Nobody else here can approve it. An admin can invite a second reviewer, or let people approve their own
                requests in the organization's settings.
              </p>
            )}
          </section>
          {/* A new request has a page of its own, so what was typed for the last one doesn't carry over. */}
          {a.canAsk && <Ask key={`ask ${a.id}`} approval={a} />}
          {a.canDecide && <Decide key={`decide ${a.id} ${a.state}`} approval={a} />}
          {a.canWithdraw && <Withdraw key={`withdraw ${a.id} ${a.state}`} approval={a} />}
          {a.earlier.length > 0 && (
            <section className="card flex flex-col gap-3 p-5">
              <h2>Earlier</h2>
              <ul className="flex flex-col gap-4">
                {a.earlier.map((e) => (
                  <li key={e.id} className="flex flex-col gap-1">
                    <Said approval={e} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <aside className="card flex flex-col gap-3.5 p-5">
          <h2>What it's about</h2>
          <dl className="facts">
            <dt>App</dt>
            <dd>
              <Link to="/apps/$id" params={{ id: a.app.id }}>
                {a.app.name}
              </Link>
            </dd>
            <dt>Owner</dt>
            <dd className="[overflow-wrap:anywhere]">{a.owner?.name ?? "No owner"}</dd>
            <dt>Risk tier</dt>
            <dd>{TIER_LABEL[a.riskTier]}</dd>
            <dt>System</dt>
            <dd className="[overflow-wrap:anywhere]">{a.system.name}</dd>
            <dt>Data</dt>
            <dd>{a.classification ? CLASS_LABEL[a.classification] : "Nobody has said yet"}</dd>
            {a.evidence.length > 0 && (
              <>
                <dt>Found in the code</dt>
                <dd className="[overflow-wrap:anywhere]">
                  {a.evidence.map((e) => (
                    <span key={e} className="block">
                      {e}
                    </span>
                  ))}
                </dd>
              </>
            )}
          </dl>
          <p className="small muted">
            Palouse records this decision. It doesn't hold the system's credentials, and it can't stop the app from
            connecting. An approval ends if the app stops using the system or its data gets more sensitive.
          </p>
        </aside>
      </div>
    </>
  );
}

function explain(a: SystemApprovalDetail): string {
  switch (a.state) {
    case "reason":
      return a.canAsk
        ? `${a.system.name} needs approval. Say below why the app uses it, so a reviewer can decide.`
        : `The scan found ${a.system.name} in the code, and it needs approval. Someone has to add it to the app first and say how sensitive its data is. If the app doesn't use it, a reviewer can say so there.`;
    case "waiting":
      return a.canDecide
        ? "Read why the app needs it, then approve or decline it below."
        : a.isYours
          ? "Someone else has to decide. You'll hear when they do."
          : "A reviewer or an admin has to decide.";
    case "approved":
      return `${a.app.name} may use ${a.system.name}.`;
    case "declined":
      return a.canAsk ? "Read why. If something changed, ask again below." : "The app isn't approved to use it.";
    case "withdrawn":
      return a.canAsk ? "It isn't approved. If the app still needs it, ask again below." : "It isn't approved.";
    case "ended":
      return "This one doesn't count anymore. A newer request took its place, the app stopped using the system, or its data got more sensitive.";
  }
}

/** Who asked, answered and ended it, and what they said. */
function Said({ approval: a }: { approval: SystemApproval }) {
  const lines = [
    a.requestedAt && { by: a.isYours ? "You" : a.requestedBy, did: "asked", at: a.requestedAt, note: a.reason },
    a.decision && {
      by: a.decision.by,
      did: `${a.decision.decision === "approve" ? "approved it" : "declined it"}${a.decision.self ? ", and had asked for it too" : ""}`,
      at: a.decision.at,
      note: a.decision.note,
    },
    a.withdrawn && {
      by: a.withdrawn.by,
      did: a.decision ? "ended the approval" : "took the request back",
      at: a.withdrawn.at,
      note: a.withdrawn.note,
    },
  ].filter((line) => !!line);
  if (!lines.length) return null;
  return (
    <ol className="flex flex-col gap-3">
      {lines.map((line) => (
        <li key={line.did} className="flex flex-col gap-0.5">
          <span className="[overflow-wrap:anywhere]">
            <strong className="font-semibold">{line.by}</strong> {line.did}
          </span>
          {line.note && (
            <span className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">“{line.note}”</span>
          )}
          <time className="small muted" dateTime={line.at}>
            {formatMoment(line.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}

function Ask({ approval: a }: { approval: SystemApprovalDetail }) {
  const navigate = useNavigate();
  const ask = useMutation({
    mutationFn: (reason: string) => api.askSystemApproval(a.app.id, a.system.id, { reason }),
    onSuccess: async ({ id }) => {
      if (id !== a.id) await navigate({ to: "/approvals/systems/$id", params: { id }, replace: true });
      await refresh();
    },
    onError: readAgain,
  });
  return (
    <form
      className="card flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        ask.mutate(String(new FormData(e.currentTarget).get("reason")));
      }}
    >
      <h2>{a.state === "reason" ? "Ask for approval" : "Ask again"}</h2>
      {a.systemNote && <p className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{a.systemNote}</p>}
      <TextArea
        label={`Why does the app need ${a.system.name}?`}
        hint="Reviewers read this. Don't put passwords or keys in it."
        name="reason"
        rows={4}
        maxLength={1_000}
        required
      />
      {ask.error && <Alert>{ask.error.message}</Alert>}
      <button type="submit" className="btn btn-primary self-start" disabled={ask.isPending}>
        Ask a reviewer
      </button>
    </form>
  );
}

function Decide({ approval: a }: { approval: SystemApprovalDetail }) {
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const send = useMutation({
    mutationFn: (decision: DecideApprovalInput["decision"]) => api.decideSystemApproval(a.id, { decision, note }),
    onSuccess: refresh,
    onError: readAgain,
  });
  const ready = a.state === "waiting";
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="decision">
      <h2 id="decision">Your decision</h2>
      {a.isYours && <p>You asked for this yourself. The record will say so.</p>}
      {!ready && <p className="max-w-[70ch]">You can decline it now. To approve it, wait until someone says why.</p>}
      <TextArea
        label="Note"
        hint="Required if you decline."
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
      {ready && a.riskTier === "business-critical" && (
        <p className="small muted">
          If you signed in more than 15 minutes ago, we'll ask for a code before you approve.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {ready && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={send.isPending}
            onClick={() => send.mutate("approve")}
          >
            Approve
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

function Withdraw({ approval: a }: { approval: SystemApprovalDetail }) {
  const [asking, setAsking] = useState(false);
  const approved = a.state === "approved";
  const send = useMutation({
    mutationFn: (note: string) => api.withdrawSystemApproval(a.id, { note }),
    onSuccess: refresh,
    onError: readAgain,
  });
  if (!asking) {
    return (
      <div className="flex flex-col gap-2">
        {send.error && <Alert>{send.error.message}</Alert>}
        <button
          type="button"
          className="btn self-start"
          disabled={send.isPending}
          onClick={() => (approved ? setAsking(true) : send.mutate(""))}
        >
          {approved ? "End this approval" : "Take the request back"}
        </button>
      </div>
    );
  }
  return (
    <form
      className="card flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get("note")));
      }}
    >
      <h2>End this approval</h2>
      <TextArea
        label="Reason"
        hint="The app's owner reads this. They can ask again."
        name="note"
        rows={3}
        maxLength={1_000}
        required
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={send.isPending}>
          End it
        </button>
        <button type="button" className="btn" onClick={() => setAsking(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
