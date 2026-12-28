import type { ReviewInput, ReviewStatus, System } from "@palouse/schemas";
import { Alert, SelectField, TextArea } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { queryClient } from "../api.ts";
import { formatMoment } from "../format.ts";
import { textIn } from "./directory.tsx";

type Record = {
  review: ReviewStatus;
  reviewNote: string | null;
  submittedBy: string;
  isYours: boolean;
  canReview: boolean;
  version: number;
  updatedAt: string;
};

/** Where something that was sent in stands, and the decision for whoever can make it. Nothing once it's approved. */
export function Review({
  record,
  what,
  send,
  to,
}: {
  record: Record;
  what: "use case" | "artifact";
  send: (input: ReviewInput) => Promise<unknown>;
  /** The list to go to after declining, because the page isn't there for them anymore. */
  to: "/use-cases" | "/artifacts";
}) {
  if (record.review === "approved") return null;
  if (record.review === "declined") {
    return (
      <section className="card flex flex-col gap-2 p-5">
        <h2>Declined</h2>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{record.reviewNote}</p>
        <p className="small muted">Only you can see this {what}. Edit it to send it in again, or delete it.</p>
      </section>
    );
  }
  if (record.canReview) return <Decide {...{ record, what, send, to }} />;
  return (
    <section className="card flex flex-col gap-2 p-5">
      <h2>Waiting for review</h2>
      <p>
        {record.isYours ? "You" : record.submittedBy} sent this in. An owner of the system or an admin will approve or
        decline it.
      </p>
    </section>
  );
}

function Decide({ record, what, send, to }: Parameters<typeof Review>[0]) {
  const navigate = useNavigate();
  const [declining, setDeclining] = useState(false);
  const decide = useMutation({
    mutationFn: send,
    onSuccess: async (_, { decision }) => {
      if (decision === "approve") return queryClient.invalidateQueries();
      queryClient.removeQueries({ type: "inactive" });
      await navigate({ to });
      // Read again when it's next needed. Doing it now could make this page ask for what it can't see as it closes.
      await queryClient.invalidateQueries({ refetchType: "none" });
    },
    // Someone else may have answered, or it changed. Show what's there now.
    onError: () => queryClient.invalidateQueries(),
  });
  return (
    <form
      className="card flex flex-col items-start gap-3 p-5 *:max-w-full"
      onSubmit={(e) => {
        e.preventDefault();
        decide.mutate({
          decision: "decline",
          version: record.version,
          note: textIn(new FormData(e.currentTarget), "note"),
        });
      }}
    >
      <h2>Waiting for your review</h2>
      <p>
        {record.isYours ? "You" : record.submittedBy} sent this in on {formatMoment(record.updatedAt)}. Check it, and
        edit it first if something's off.
      </p>
      {declining && (
        <div className="w-full">
          <TextArea
            label="Why not?"
            name="note"
            rows={3}
            maxLength={2000}
            required
            hint={`${record.isYours ? "You" : record.submittedBy} can read this, change the ${what} and send it again. Nobody else will see it.`}
          />
        </div>
      )}
      {decide.error && <Alert>{decide.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {declining ? (
          <>
            <button key="send" type="submit" className="btn btn-primary" disabled={decide.isPending}>
              Decline {what}
            </button>
            <button key="back" type="button" className="btn" onClick={() => setDeclining(false)}>
              Go back
            </button>
          </>
        ) : (
          <>
            <button
              key="approve"
              type="button"
              className="btn btn-primary"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ decision: "approve", version: record.version })}
            >
              Approve
            </button>
            <button key="decline" type="button" className="btn" onClick={() => setDeclining(true)}>
              Decline
            </button>
          </>
        )}
      </div>
    </form>
  );
}

/** Says what happens when it's saved, before it is. */
export function WhoReviews({ systems, chosen, admin }: { systems: System[]; chosen: string[]; admin: boolean }) {
  if (admin || systems.some((s) => chosen.includes(s.id) && s.details?.canEdit)) return null;
  return (
    <p className="rounded-(--radius-control) bg-(--sunken) p-3">
      An owner of the system approves this before it's on the list. If it has no owner who can sign in, an admin does.
      Everyone can see it while it waits.
    </p>
  );
}

/** Choose several from a list: one box to add, and what's chosen under it. */
export function PickMany({
  label,
  hint,
  none,
  options,
  chosen,
  onChange,
}: {
  label: string;
  hint: string;
  none: string;
  /** `about` is only shown when two of them have the same name. */
  options: { id: string; name: string; about?: string | null }[];
  chosen: string[];
  onChange: (ids: string[]) => void;
}) {
  const picked = options.filter((o) => chosen.includes(o.id));
  const left = options.filter((o) => !chosen.includes(o.id));
  const called = ({ id, name, about }: (typeof options)[number]) =>
    about && options.some((o) => o.id !== id && o.name === name) ? `${name} (${about})` : name;
  return (
    <div className="flex flex-col gap-2">
      <SelectField
        label={label}
        hint={hint}
        value=""
        disabled={!left.length}
        onChange={(e) => e.target.value && onChange([...chosen, e.target.value])}
      >
        <option value="">{left.length ? "Choose one to add" : none}</option>
        {left.map((o) => (
          <option key={o.id} value={o.id}>
            {called(o)}
          </option>
        ))}
      </SelectField>
      {picked.length > 0 && (
        <ul aria-label={`${label}, chosen`}>
          {picked.map((o) => (
            <li key={o.id} className="flex items-center gap-3 border-b border-(--line) py-2 last:border-0">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{called(o)}</span>
              <button
                type="button"
                className="btn"
                aria-label={`Remove ${called(o)}`}
                onClick={() => onChange(chosen.filter((id) => id !== o.id))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
