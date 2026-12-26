import type { AuditEvent } from "@palouse/schemas";
import { Alert, Icon } from "@palouse/ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api, queries } from "../api.ts";
import { formatMoment, plural } from "../format.ts";
import { PageHeader } from "../layout.tsx";

const ACTIONS: Record<string, string> = {
  "app.registered": "added",
  "app.updated": "changed",
  "app.retired": "retired",
  "app.restored": "brought back",
  "request.requested": "asked for the app",
  "request.changed": "changed the request for",
  "request.asked": "asked a question about the request for",
  "request.answered": "answered a question about the request for",
  "request.accepted": "accepted the request for",
  "request.declined": "declined the request for",
  "request.added": "added an app for the request",
  "scan.requested": "started a scan of",
  "scan.finished": "finished scanning",
  "system.renamed": "renamed a system to",
  "system.combined": "combined a system into",
  "connection.added": "connected",
  "connection.removed": "disconnected",
  "person.created": "listed",
  "team.created": "created the team",
  "member.invited": "invited",
  "member.joined": "joined as",
  "member.role_changed": "changed the role of",
  "member.removed": "removed",
  "member.two_step_reset": "turned off two-step sign-in for",
  "member.signed_out": "signed out everywhere",
  "organization.suspended": "suspended",
  "organization.resumed": "opened again",
  "organization.restored": "brought back",
  "organization.domain_released": "stopped new sign-ups from joining",
  "organization.renamed": "renamed the organization to",
  "organization.deleted": "deleted",
  "organization.created": "created",
  "organization.set_up": "finished setting up",
  "organization.two_step_changed": "changed two-step sign-in for",
  "organization.ai_review_changed": "changed the AI review for",
  "member.asked": "asked to join",
  "standard.created": "added the policy",
  "standard.updated": "changed the policy",
  "standard.deleted": "deleted the policy",
  "token.created": "made the API token",
  "token.removed": "removed the API token",
  "invitation.revoked": "canceled the invitation for",
};
const FIELDS: Record<string, string> = {
  builderTool: "Built with",
  deployedUrl: "Web address",
  deployedAt: "Deployed on",
  riskTier: "Risk tier",
  systems: "Systems",
  source: "Repo",
  ticketUrl: "Ticket",
  requireTwoStep: "Required for everyone",
  domain: "Email domain",
  aiReview: "Send code to Anthropic",
  // Entries from before systems were records of their own.
  dataSources: "Data",
};
const label = (field: string) => FIELDS[field] ?? field.charAt(0).toUpperCase() + field.slice(1);

function show(value: unknown): string {
  if (value === null || value === undefined || value === "") return "nothing";
  if (value === true) return "yes";
  if (value === false) return "no";
  if (Array.isArray(value)) return value.map((v) => v?.name ?? String(v)).join(", ") || "nothing";
  const text = String(value);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

export function Activity() {
  const check = useQuery(queries.auditCheck);
  const log = useInfiniteQuery({
    queryKey: ["audit", "events"],
    queryFn: ({ pageParam }) => api.audit(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => (page.length === 50 ? page.at(-1)?.seq : undefined),
  });
  const error = log.error ?? check.error;
  return (
    <>
      <PageHeader title="Activity" sub="Who changed what, and when. Nobody can edit this from Palouse." />
      {check.data?.ok === false && (
        <Alert>
          Entry {check.data.brokenAt} was changed or removed outside Palouse. Treat this log as unreliable from there
          on, and compare it with a backup.
        </Alert>
      )}
      {check.data?.ok && (
        <p className="flex items-center gap-2 px-1 text-(--ok)">
          <Icon name="ok" />
          {plural(check.data.count, "entry", "entries")} checked, none altered.
        </p>
      )}
      {error && <Alert>{error.message}</Alert>}
      <ol className="card" aria-label="Activity">
        {log.data?.pages.flat().map((e) => (
          <Entry key={e.id} event={e} />
        ))}
      </ol>
      {log.hasNextPage && (
        <button type="button" className="btn self-center" disabled={log.isFetching} onClick={() => log.fetchNextPage()}>
          Show older
        </button>
      )}
    </>
  );
}

function Entry({ event }: { event: AuditEvent }) {
  const changes = event.before && event.after ? Object.keys(event.after).filter((field) => field !== "retired") : [];
  return (
    <li className="flex flex-col gap-0.5 border-b border-(--line) px-4 py-3 last:border-0">
      <p className="[overflow-wrap:anywhere]">
        <strong className="font-semibold">{event.actorName}</strong> {ACTIONS[event.action] ?? event.action}{" "}
        <strong className="font-semibold">
          {event.action === "member.joined" ? show(event.after?.role) : event.entityName}
        </strong>
      </p>
      {changes.map((field) => (
        <p key={field} className="small [overflow-wrap:anywhere]">
          {label(field)}: {show(event.before?.[field])} to {show(event.after?.[field])}
        </p>
      ))}
      {event.after?.ownRequest === true && <p className="small">Decided on their own request</p>}
      {event.action === "scan.finished" && event.after && (
        <p className="small [overflow-wrap:anywhere]">
          {event.after.result === "failed"
            ? `It failed. ${show(event.after.error ?? "Some checks didn't finish.")} `
            : ""}
          {"opened" in event.after && `${show(event.after.opened)} new, ${show(event.after.resolved)} fixed`}
        </p>
      )}
      <time className="small muted" dateTime={event.at}>
        {formatMoment(event.at)}
      </time>
      {event.actorEmail && <span className="small muted [overflow-wrap:anywhere]">{event.actorEmail}</span>}
    </li>
  );
}
