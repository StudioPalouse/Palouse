import {
  type AskWaiverInput,
  type FindingDetail,
  WAIVER_DAYS,
  type Waiver,
  type WaiverKind,
  type WaiverState,
} from "@palouse/schemas";
import { Alert, SelectField, Severity, TextArea } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError, api, queryClient } from "../api.ts";
import { formatMoment, TIER_LABEL } from "../format.ts";

/** It changes the lists of findings, the counts in the menu and what the release rules say about the app. */
const refresh = () => queryClient.invalidateQueries();
const readAgain = (error: Error) => {
  if (error instanceof ApiError && error.status === 409) return refresh();
};

export const WAIVER_ASKS: Record<WaiverKind, string> = {
  accepted: "Accept a problem for now",
  not_a_problem: "Say that it's not a problem",
};
const forDays = (w: Waiver) => (w.days === null ? WAIVER_ASKS[w.kind] : `${WAIVER_ASKS[w.kind]}, for ${w.days} days`);

export function WaiverList({ title, waivers }: { title: string; waivers: Waiver[] }) {
  if (!waivers.length) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1">
        {title} ({waivers.length})
      </h2>
      <ul className="card overflow-hidden" aria-label={title}>
        {waivers.map((w) => (
          <li key={w.id} className="border-b border-(--line) last:border-0">
            <Link to="/findings/$id" params={{ id: w.finding.id }} className="finding-row">
              <Severity level={w.finding.severity} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold [overflow-wrap:anywhere]">{w.finding.title}</span>
                <span>{forDays(w)}</span>
                <span className="small muted [overflow-wrap:anywhere]">
                  {w.app.name}, {TIER_LABEL[w.riskTier].toLowerCase()}. {w.isYours ? "You" : w.requestedBy} asked on{" "}
                  {formatMoment(w.createdAt)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What people asked and decided about a finding, and the forms for whoever can do something now. */
export function Waivers({ finding: f }: { finding: FindingDetail }) {
  const now = f.waivers.find((w) => w.state === "waiting" || w.state === "approved");
  const earlier = f.waivers.filter((w) => w !== now);
  if (!now && !f.canAsk && !earlier.length) return null;
  return (
    <>
      {now && <Current waiver={now} />}
      {f.canAsk && <Ask finding={f} />}
      {earlier.length > 0 && (
        <section className="card flex flex-col gap-3 p-5">
          <h2>Earlier requests</h2>
          <ul className="flex flex-col gap-3">
            {earlier.map((w) => (
              <li key={w.id} className="flex flex-col gap-0.5">
                <span className="[overflow-wrap:anywhere]">
                  <strong className="font-semibold">{ENDED[w.state]}.</strong> {forDays(w)}
                </span>
                <Said waiver={w} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
const ENDED: Record<WaiverState, string> = {
  waiting: "Waiting",
  approved: "Approved",
  declined: "Declined",
  withdrawn: "Taken back",
  ended: "Ended early",
  expired: "The time is over",
  outdated: "Out of date",
};

function Said({ waiver: w }: { waiver: Waiver }) {
  return (
    <>
      <p className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">“{w.reason}”</p>
      <p className="small muted [overflow-wrap:anywhere]">
        {w.isYours ? "You" : w.requestedBy} asked on {formatMoment(w.createdAt)}.
        {w.decision &&
          ` ${w.decision.by} ${w.state === "declined" ? "declined" : "approved"} it on ${formatMoment(w.decision.at)}${w.decision.self ? ", and had asked for it too" : ""}.`}
      </p>
      {w.decision?.note && (
        <p className="max-w-[70ch] whitespace-pre-wrap [overflow-wrap:anywhere]">“{w.decision.note}”</p>
      )}
    </>
  );
}

function Current({ waiver: w }: { waiver: Waiver }) {
  const end = useMutation({ mutationFn: () => api.endWaiver(w.id), onSuccess: refresh, onError: readAgain });
  const waiting = w.state === "waiting";
  const title = waiting
    ? w.kind === "accepted"
      ? `Asked to accept this for ${w.days} days`
      : "Asked to say that it's not a problem"
    : w.kind === "accepted"
      ? `Accepted until ${formatMoment(w.expiresAt ?? w.createdAt)}`
      : "A reviewer agreed that it's not a problem";
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="waiver">
      <h2 id="waiver">{title}</h2>
      <Said waiver={w} />
      {waiting && !w.waitsForYou && (
        <p className="max-w-[70ch]">
          {w.isYours
            ? "Another reviewer or admin has to decide. Until then it counts in the release rules."
            : "A reviewer or an admin has to decide. Until then it counts in the release rules."}
        </p>
      )}
      {!waiting && (
        <p className="max-w-[70ch]">
          {w.kind === "accepted"
            ? "It doesn't block a release until then. After that, or if it gets more serious, it's open again."
            : "It doesn't count in the release rules while the code there stays the same."}
        </p>
      )}
      {w.waitsForYou && <Decide waiver={w} />}
      {end.error && <Alert>{end.error.message}</Alert>}
      {w.canEnd && (
        <button type="button" className="btn self-start" disabled={end.isPending} onClick={() => end.mutate()}>
          {waiting ? "Take it back" : "Open it again"}
        </button>
      )}
    </section>
  );
}

function Decide({ waiver: w }: { waiver: Waiver }) {
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const send = useMutation({
    mutationFn: (decision: "approve" | "decline") => api.decideWaiver(w.id, { decision, note }),
    onSuccess: refresh,
    onError: readAgain,
  });
  return (
    <div className="flex flex-col gap-3 border-t border-(--line) pt-3">
      {w.isYours && <p>You asked for this yourself. The record will say so.</p>}
      <TextArea
        label="Note"
        hint="Required if you decline."
        error={missing ? "Say why, so they know what to do" : undefined}
        rows={3}
        maxLength={1_000}
        value={note}
        onChange={(e) => {
          setNote(e.target.value);
          setMissing(false);
        }}
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      {w.riskTier === "business-critical" && (
        <p className="small muted">
          If you signed in more than 15 minutes ago, we'll ask for a code before you approve.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={send.isPending}
          onClick={() => send.mutate("approve")}
        >
          {w.days === null ? "Agree" : `Accept for ${w.days} days`}
        </button>
        <button
          type="button"
          className="btn"
          disabled={send.isPending}
          onClick={() => (note.trim() ? send.mutate("decline") : setMissing(true))}
        >
          Decline
        </button>
      </div>
    </div>
  );
}

function Ask({ finding: f }: { finding: FindingDetail }) {
  const [kind, setKind] = useState<WaiverKind>();
  const ask = useMutation({
    mutationFn: (input: AskWaiverInput) => api.askWaiver(f.id, input),
    onSuccess: refresh,
    onError: readAgain,
  });
  const allowed = WAIVER_DAYS.filter((d) => d < f.longestWaiver);
  const days = [...allowed, ...(f.longestWaiver <= 90 ? [f.longestWaiver] : [])];
  if (!kind) {
    return (
      <section className="card flex flex-col gap-3 p-5">
        <h2>Can't fix it now?</h2>
        <p className="max-w-[70ch]">
          {f.canDecide
            ? "Ask a reviewer to accept it for a while."
            : "Ask a reviewer to accept it for a while, or to agree that it's not a problem."}
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => setKind("accepted")}>
            Ask to accept it for now
          </button>
          {/* Where the AI review ruled it out, a reviewer answers that above, without asking anyone. */}
          {!f.canDecide && (
            <button type="button" className="btn" onClick={() => setKind("not_a_problem")}>
              It's not a problem
            </button>
          )}
        </div>
      </section>
    );
  }
  return (
    <form
      className="card flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const reason = String(form.get("reason"));
        ask.mutate(kind === "accepted" ? { kind, reason, days: Number(form.get("days")) } : { kind, reason });
      }}
    >
      <h2>{kind === "accepted" ? "Accept it for now" : "It's not a problem"}</h2>
      <TextArea
        label="Reason"
        hint={
          kind === "accepted"
            ? "Say why it can wait, and what keeps people safe until then."
            : "Say what makes it harmless, so the reviewer can check."
        }
        name="reason"
        rows={3}
        maxLength={1_000}
        required
      />
      {kind === "accepted" && (
        <SelectField
          label="For how long"
          name="days"
          hint={`Your release rules allow ${f.longestWaiver} days at most.`}
        >
          {days.map((d) => (
            <option key={d} value={d}>
              {d === 1 ? "1 day" : `${d} days`}
            </option>
          ))}
        </SelectField>
      )}
      {ask.error && <Alert>{ask.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={ask.isPending}>
          Ask a reviewer
        </button>
        <button type="button" className="btn" onClick={() => setKind(undefined)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
