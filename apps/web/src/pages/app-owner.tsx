import type { App } from "@palouse/schemas";
import { Alert } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api, queryClient } from "../api.ts";
import { formatDay } from "../format.ts";

/** An app in use that nobody owns, or whose owner an admin removed. */
export const needsOwner = (app: App) => app.status !== "retired" && (!app.owner || app.ownerLeft);
export const ownerText = (app: App) =>
  !app.owner ? "No owner" : app.ownerLeft ? `${app.owner.name} (has left)` : app.owner.name;

/** For whoever can edit the app. */
export function MissingOwner({ app }: { app: App }) {
  return (
    <section className="card flex flex-col items-start gap-3 p-5" aria-labelledby="missing-owner">
      <h2 id="missing-owner">This app needs an owner</h2>
      <p className="max-w-[70ch]">
        {app.owner ? `${app.owner.name} owned it and has left.` : "Nobody owns it."} Choose someone who knows what it's
        for and can fix it or get it fixed.
      </p>
      <Link to="/apps/$id/edit" params={{ id: app.id }} className="btn">
        Choose an owner
      </Link>
    </section>
  );
}

/** Asks the owner, or an admin, whether people still need the app. */
export function StillNeeded({ app, review }: { app: App; review: NonNullable<App["review"]> }) {
  const answer = useMutation({
    mutationFn: (needed: boolean) => (needed ? api.confirmApp(app.id) : api.updateApp(app.id, { retired: true })),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const systems = app.systems.map((s) => s.name).join(", ");
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="still-needed">
      <h2 id="still-needed">Is this app still needed?</h2>
      <p className="max-w-[70ch]">
        {review.state === "late"
          ? `An answer was due on ${formatDay(review.dueAt)}.`
          : `Please answer by ${formatDay(review.dueAt)}.`}{" "}
        {review.confirmedAt
          ? `Someone last said yes on ${formatDay(review.confirmedAt)}.`
          : `It was added on ${formatDay(app.createdAt)}.`}{" "}
        Retiring it here keeps its record. It doesn't turn the app off where it runs.
      </p>
      <dl className="facts">
        <dt>Systems it uses</dt>
        <dd>{systems || "None listed"}</dd>
        <dt>Live at</dt>
        <dd className="[overflow-wrap:anywhere]">{app.deployedUrl ? new URL(app.deployedUrl).host : "Not set"}</dd>
      </dl>
      {answer.error && <Alert>{answer.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary"
          disabled={answer.isPending}
          onClick={() => answer.mutate(true)}
        >
          Yes, keep it
        </button>
        <button type="button" className="btn" disabled={answer.isPending} onClick={() => answer.mutate(false)}>
          No, retire it
        </button>
        {!needsOwner(app) && (
          <Link to="/apps/$id/edit" params={{ id: app.id }} className="btn">
            Someone else owns it
          </Link>
        )}
      </div>
    </section>
  );
}
