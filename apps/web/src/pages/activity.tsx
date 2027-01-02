import {
  type AuditEvent,
  type Classification,
  type IncidentImpactLevel,
  type Module,
  type OwnerKind,
  outsideLabel,
  READY_MODULES,
  RISK_LEVEL_LABEL,
  type RiskLevel,
  ROLLOUT_STATUS_LABEL,
  type RolloutStatus,
  type SystemStatus,
} from "@palouse/schemas";
import { Alert, Icon } from "@palouse/ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api, queries } from "../api.ts";
import {
  CLASS_LABEL,
  formatMoment,
  formatPlainDay,
  IMPACT_LABEL,
  OWNER_LABEL,
  plural,
  SYSTEM_STATUS_LABEL,
} from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

const ACTIONS: Record<string, string> = {
  "app.registered": "added",
  "app.updated": "changed",
  "app.confirmed": "said that people still need",
  "app.retired": "retired",
  "app.repo_changed": "saw a change to the repo of",
  "app.findings_cleared": "cleared findings that can't be checked again on",
  "app.restored": "brought back",
  "app.system_dismissed": "said that a system isn't used by",
  "request.requested": "asked for the app",
  "request.changed": "changed the request for",
  "request.asked": "asked a question about the request for",
  "request.answered": "answered a question about the request for",
  "request.accepted": "accepted the request for",
  "request.declined": "declined the request for",
  "request.added": "added an app for the request",
  "scan.requested": "started a scan of",
  "scan.finished": "finished scanning",
  "pull_scan.finished": "finished scanning a pull request for",
  "url_check.requested": "started a check of the live address of",
  "url_check.finished": "finished checking the live address of",
  "results.received": "sent scan results for",
  "results.cleared": "stopped using a scanner for",
  "scan.uploaded": "uploaded code to scan for",
  "system.created": "added the system",
  "system.deleted": "deleted the system",
  "system.owner_added": "named an owner of",
  "system.status_posted": "posted an update on",
  "system.status_removed": "removed an update on",
  "system.logo_changed": "uploaded a logo for",
  "system.logo_removed": "removed the logo of",
  "vendor.created": "added the vendor",
  "vendor.updated": "changed the vendor",
  "vendor.deleted": "deleted the vendor",
  "use_case.added": "added the use case",
  "use_case.submitted": "sent in the use case",
  "use_case.resent": "sent in a new version of the use case",
  "use_case.updated": "changed the use case",
  "use_case.approved": "approved the use case",
  "use_case.declined": "declined a use case:",
  "use_case.deleted": "deleted a use case:",
  "artifact.added": "added the artifact",
  "artifact.submitted": "sent in the artifact",
  "artifact.resent": "sent in a new version of the artifact",
  "artifact.updated": "changed the artifact",
  "artifact.approved": "approved the artifact",
  "artifact.declined": "declined an artifact:",
  "artifact.deleted": "deleted an artifact:",
  "artifact.registered": "made an app from the artifact",
  "incident.created": "added the incident",
  "incident.updated": "changed the incident",
  "incident.deleted": "deleted an incident:",
  "incident.impact_set": "recorded the impact of the incident",
  "incident.impact_removed": "took a system off the incident",
  "system_approval.started": "started an approval of a system for",
  "system_approval.requested": "asked to use a system in",
  "system_approval.approved": "approved a system for",
  "system_approval.declined": "declined a system for",
  "system_approval.withdrawn": "ended the approval of a system for",
  "system_approval.taken_back": "took back a request about a system in",
  "system_approval.ended": "closed the approval of a system for",
  "waiver.requested": "asked about a finding in",
  "waiver.approved": "approved a request about a finding in",
  "waiver.declined": "declined a request about a finding in",
  "waiver.withdrawn": "took back a request about a finding in",
  "waiver.ended": "opened a finding again in",
  "release.requested": "asked to release",
  "release.approved": "approved a release of",
  "release.declined": "declined a release of",
  "release.withdrawn": "withdrew the request to release",
  "ai_request.submitted": "asked for the AI tool",
  "ai_request.updated": "changed the request for the AI tool",
  "ai_request.resubmitted": "sent in a new version of the request for the AI tool",
  "ai_request.withdrawn": "withdrew the request for the AI tool",
  "ai_request.commented": "commented on the request for the AI tool",
  "ai_request.changes_requested": "asked for changes to the request for the AI tool",
  "ai_request.stage_approved": "approved a stage of the request for the AI tool",
  "ai_request.approved": "made the last approval for the AI tool",
  "ai_request.rejected": "rejected the request for the AI tool",
  "ai_tool.approved": "listed an approved AI tool:",
  "ai_tool.added": "added an AI tool:",
  "ai_tool.updated": "changed the AI details of",
  "ai_tool.removed": "took off the list of AI tools:",
  "ai_tool.capability_added": "added a use of",
  "ai_tool.capability_updated": "changed a use of",
  "ai_tool.capability_removed": "removed a use of",
  "ai_tool.usage_recorded": "recorded the usage of",
  "ai_tool.usage_removed": "removed usage numbers of",
  "ai_tool.rollout_changed": "changed a team's progress with",
  "ai_stage.created": "added the AI council stage",
  "ai_stage.updated": "changed the AI council stage",
  "ai_stage.deleted": "deleted an AI council stage:",
  "ai_council.reordered": "changed the order of",
  "system.updated": "changed the details of",
  "system.owner_removed": "removed an owner from",
  "system.host_named": "named an address of",
  "system.renamed": "renamed a system to",
  "system.combined": "combined a system into",
  "connection.added": "connected",
  "connection.removed": "disconnected",
  "connection.lost": "lost access to",
  "connection.restored": "got access back to",
  "person.created": "listed",
  "person.updated": "changed the details of",
  "person.deleted": "stopped listing",
  "team.created": "created the team",
  "team.updated": "changed the team",
  "team.deleted": "deleted the team",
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
  "organization.modules_changed": "changed the modules for",
  "organization.base_images_changed": "changed the approved base images of",
  "organization.review_days_changed": "changed how often owners are asked about their apps in",
  "organization.self_approval_changed": "changed who can approve their own releases in",
  "organization.ai_review_changed": "changed the AI review for",
  "member.asked": "asked to join",
  "finding.ruling_agreed": "agreed that a finding isn't a problem in",
  "finding.ruling_rejected": "kept a finding open in",
  "policy.published": "published the release rules",
  "design_system.created": "started the design system",
  "design_system.updated": "changed the settings of the design system",
  "design_system.published": "published a version of the design system",
  "design_system.file_added": "added a file to the design system",
  "design_system.deleted": "deleted the design system",
  "team.design_system_changed": "changed the design system of the team",
  "standard.created": "added the policy",
  "standard.updated": "changed the policy",
  "standard.deleted": "deleted the policy",
  "standard.proposed": "suggested a change to the policy",
  "standard.proposal_declined": "declined a suggestion for the policy",
  "standard.proposal_withdrawn": "took back a suggestion for the policy",
  "agent.connected": "connected the agent",
  "agent.disconnected": "disconnected the agent",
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
  host: "Address",
  source: "Repo",
  uploadHash: "SHA-256",
  repo: "Repo",
  problem: "Problem reading it",
  ticketUrl: "Ticket",
  use: "What to use",
  avoid: "What to avoid",
  ownerTeam: "Owner team",
  riskTiers: "Risk tiers",
  builderTools: "Built with",
  requireTwoStep: "Required for everyone",
  domain: "Email domain",
  aiReview: "Send code to Anthropic",
  pull: "Pull request",
  aiReviewPushes: "Also for new code",
  baseImages: "Base images",
  selfApproval: "Approving your own requests",
  personalDays: "Personal, in days",
  teamDays: "Team, in days",
  criticalDays: "Business-critical, in days",
  askAgain: "Next answer due",
  title: "Job title",
  businessValue: "Why it matters",
  externalId: "ID in the system",
  occurredOn: "Date",
  sourceUrl: "Source",
  vendorResponse: "What the vendor said",
  vendorName: "Vendor",
  url: "Link",
  statusPageUrl: "Status page",
  isPlatform: "People build on it",
  supportKind: "Support by",
  supportContact: "Support contact",
  supportTeam: "Support team",
  renewalDate: "Renewal date",
  noticeDays: "Notice days",
  contractUrl: "Link to the contract",
  securityUrl: "Security page",
  contactName: "Contact name",
  contactEmail: "Contact email",
  contactPhone: "Contact phone",
  needsApproval: "Needs approval",
  approvalNote: "What to say when asking",
  riskLevel: "Risk level",
  lowestRisk: "Lowest risk level",
  reviewDue: "Look again by",
  expectedUsers: "Expected users",
  capability: "Use",
  ruling: "Allowed",
  rule: "To pass",
  members: "People",
  businessCase: "Why",
  dataDescription: "Data",
  estimatedCost: "Cost",
  personalData: "Personal data",
  confidentialData: "Confidential data",
  writeAccess: "Acts in other systems",
  autonomous: "Acts on its own",
  customerFacing: "Seen by customers",
  peopleDecisions: "Decides about people",
  trainsOnData: "Trains on your data",
  // Entries from before systems were records of their own.
  dataSources: "Data",
};
const label = (field: string, type?: string) =>
  (field === "title" && type !== "person" ? undefined : FIELDS[field]) ??
  field.charAt(0).toUpperCase() + field.slice(1);

const itemName = (item: { name?: string } | string, field?: string) =>
  typeof item === "object"
    ? item?.name
    : field === "modules"
      ? (READY_MODULES[item as Module]?.label ?? item)
      : String(item);

function show(value: unknown, field?: string): string {
  if (value === null || value === undefined || value === "") return "nothing";
  if (value === true) return "yes";
  if (value === false) return "no";
  if (Array.isArray(value)) return value.map((v) => itemName(v, field)).join(", ") || "nothing";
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
      <ActivityEntries events={log.data?.pages.flat() ?? []} />
      {log.hasNextPage && (
        <button type="button" className="btn self-center" disabled={log.isFetching} onClick={() => log.fetchNextPage()}>
          Show older
        </button>
      )}
    </>
  );
}

export const ActivityEntries = ({ events }: { events: AuditEvent[] }) => (
  <ol className="card" aria-label="Activity">
    {events.map((e) => (
      <Entry key={e.id} event={e} />
    ))}
  </ol>
);

/** The last few changes to one record, for the people who can read the log. */
export function RecordActivity({ id }: { id: string }) {
  const { org } = useMe();
  const { data } = useQuery({ ...queries.auditAbout(id), enabled: org.role !== "member" });
  if (!data?.length) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1">Recent activity</h2>
      <ActivityEntries events={data.slice(0, 8)} />
    </section>
  );
}

/** Entries that say what's so now, and not each value from before. */
const WHOLE = new Set(["incident.impact_set", "ai_tool.rollout_changed", "ai_tool.usage_recorded"]);

/** What one entry was about, when that isn't a change from one value to another. */
function aboutEntry({ action, before, after }: AuditEvent) {
  const about = after ?? before;
  if (/^system\.owner_/.test(action) && about?.owner) return `${about.owner}, ${OWNER_LABEL[about.kind as OwnerKind]}`;
  if (/^incident\.impact_/.test(action)) {
    const impact = IMPACT_LABEL[about?.impact as IncidentImpactLevel];
    return action === "incident.impact_set" ? `${about?.system}: ${impact}` : String(about?.system);
  }
  if (action === "ai_tool.rollout_changed") {
    return `${about?.team}: ${ROLLOUT_STATUS_LABEL[about?.status as RolloutStatus]}`;
  }
  if (/^ai_tool\.usage_/.test(action)) return `${about?.activeUsers} using it on ${formatPlainDay(String(about?.day))}`;
  if (/^ai_tool\.capability_/.test(action) && about?.capability) return String(about.capability);
  if (/^results\./.test(action)) {
    const name = outsideLabel(String(about?.tool));
    return action === "results.cleared"
      ? `${name}, ${plural(Number(about?.cleared), "finding")} cleared`
      : `${name}, ${about?.pull ? `pull request #${about.pull}, ` : ""}${about?.result === "failed" ? "not complete, " : ""}${about?.opened} new, ${about?.resolved} fixed`;
  }
  if (/^system_approval\./.test(action)) {
    const data = CLASS_LABEL[about?.classification as Classification];
    return `${about?.system}${data ? `, ${data.toLowerCase()} data` : ""}${about?.recentSignIn === true ? ", with a recent sign-in" : ""}`;
  }
  if (/^ai_request\./.test(action)) {
    if (about?.stage) return String(about.stage);
    return action === "ai_request.submitted" ? `${RISK_LEVEL_LABEL[about?.riskLevel as RiskLevel]} risk` : null;
  }
  return /^system\.status_/.test(action) ? SYSTEM_STATUS_LABEL[about?.status as SystemStatus] : null;
}

function Entry({ event }: { event: AuditEvent }) {
  const changes =
    event.before && event.after && !WHOLE.has(event.action)
      ? Object.keys(event.after).filter((field) => !["retired", "changed", "capability", "proposalId"].includes(field))
      : [];
  // What people typed isn't in the log, only that it changed.
  const typed = Array.isArray(event.after?.changed)
    ? event.after.changed.map((field) => label(String(field), event.entityType))
    : [];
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
          {label(field, event.entityType)}: {show(event.before?.[field], field)} to {show(event.after?.[field], field)}
        </p>
      ))}
      {aboutEntry(event) && <p className="small [overflow-wrap:anywhere]">{aboutEntry(event)}</p>}
      {typed.length > 0 && <p className="small">Changed: {typed.join(", ")}</p>}
      {event.action === "app.findings_cleared" && <p className="small">Findings: {show(event.after?.cleared)}</p>}
      {event.action.startsWith("release.") && event.after && (
        <p className="small [overflow-wrap:anywhere]">
          {event.after.pull ? `Pull request #${show(event.after.pull)}, ` : ""}
          {show(event.after.code).slice(0, 7)}
          {event.after.needed && Number(event.after.needed) > 1
            ? `, approval ${show(event.after.approvals)} of ${show(event.after.needed)}`
            : ""}
          {event.after.recentSignIn === true && ", with a recent sign-in"}
        </p>
      )}
      {event.action.startsWith("waiver.") && event.after && (
        <p className="small [overflow-wrap:anywhere]">
          {show(event.after.rule)}, {show(event.after.severity)}.{" "}
          {event.after.kind === "accepted" ? "Accepted for now" : "Not a problem"}
          {event.after.days ? `, for ${show(event.after.days)} days` : ""}
          {event.after.recentSignIn === true && ", with a recent sign-in"}
        </p>
      )}
      {event.after?.ownRequest === true && <p className="small">Decided on their own request</p>}
      {(event.action === "scan.finished" ||
        event.action === "pull_scan.finished" ||
        event.action === "url_check.finished") &&
        event.after && (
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
