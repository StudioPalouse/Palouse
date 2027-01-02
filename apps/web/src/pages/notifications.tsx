import type { Notification } from "@palouse/schemas";
import { Alert, Icon } from "@palouse/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import { api, modulesOn, queries, queryClient } from "../api.ts";
import { formatMoment, plural } from "../format.ts";

/** Why an admin is asked about an app. The owner is asked without one. */
const ASKED_BECAUSE: Record<string, string> = {
  no_owner: "It has no owner.",
  owner_left: "Its owner has left.",
  no_account: "Its owner can't sign in to Palouse.",
  no_answer: "Its owner hasn't answered.",
};

/** What to say, and where to go. */
function news(n: Notification): { title: string; about: string; to: LinkProps } {
  const app = n.app?.name ?? "An app";
  const scan: LinkProps = n.scanId ? { to: "/scans/$id", params: { id: n.scanId } } : { to: "/apps" };
  const address = n.scanKind === "url";
  const outside = n.scanKind === "outside";
  const idea = n.request?.name ?? "an app";
  const request: LinkProps = n.request ? { to: "/apps/requests/$id", params: { id: n.request.id } } : { to: "/apps" };
  const tool = n.aiRequest?.name ?? "an AI tool";
  const aiRequest: LinkProps = n.aiRequest
    ? { to: "/requests/ai/$id", params: { id: n.aiRequest.id } }
    : { to: "/requests" };
  const [what, name, sent]: [string, string, LinkProps] = n.useCase
    ? ["use case", n.useCase.name, { to: "/use-cases/$id", params: { id: n.useCase.id } }]
    : ["artifact", n.artifact?.name ?? "It", n.artifact ? { to: "/artifacts/$id", params: { id: n.artifact.id } } : {}];
  const approval: LinkProps = n.approvalId
    ? { to: "/approvals/$id", params: { id: n.approvalId } }
    : { to: "/approvals" };
  const finding: LinkProps = n.findingId ? { to: "/findings/$id", params: { id: n.findingId } } : { to: "/approvals" };
  const needed = n.detail ?? "a system";
  const system: LinkProps = n.systemApprovalId
    ? { to: "/approvals/systems/$id", params: { id: n.systemApprovalId } }
    : { to: "/approvals" };
  const suggestion: LinkProps = n.standardProposalId
    ? { to: "/policies/suggestions/$id", params: { id: n.standardProposalId } }
    : { to: "/policies" };
  switch (n.type) {
    case "standard_proposed":
      return {
        title: n.detail ? `A suggestion for the policy "${n.detail}"` : "Someone suggested a new policy",
        about: "Read it, then publish or decline it.",
        to: suggestion,
      };
    case "standard_published":
      return { title: `Your suggestion for "${n.detail}" was published`, about: "It counts now.", to: suggestion };
    case "standard_declined":
      return { title: `Your suggestion for "${n.detail}" was declined`, about: "Read why.", to: suggestion };
    case "system_approval_needed":
      return { title: `${app} needs approval for ${needed}`, about: "Say why the app uses it.", to: system };
    case "system_approval_requested":
      return {
        title: `${app} asks to use ${needed}`,
        about: "Read why, then approve or decline.",
        to: system,
      };
    case "system_approval_approved":
      return { title: `${app} may use ${needed}`, about: "A reviewer approved it.", to: system };
    case "system_approval_declined":
      return { title: `${app} may not use ${needed}`, about: "Read why.", to: system };
    case "system_approval_withdrawn":
      return { title: `${app} isn't approved for ${needed} anymore`, about: "Read why.", to: system };
    case "waiver_requested":
      return {
        title: `A finding in ${app} needs your answer`,
        about: "Read why, then approve or decline.",
        to: finding,
      };
    case "waiver_approved":
      return { title: `A request about a finding in ${app} was approved`, about: "See until when.", to: finding };
    case "waiver_declined":
      return {
        title: `A request about a finding in ${app} was declined`,
        about: "Read why, then fix it.",
        to: finding,
      };
    case "release_requested":
      return {
        title: `A release of ${app} needs approval`,
        about: "Look at it, then approve or decline.",
        to: approval,
      };
    case "release_approved":
      return { title: `A release of ${app} was approved`, about: "It counts for that code only.", to: approval };
    case "release_declined":
      return { title: `A release of ${app} was declined`, about: "Read why, then fix it and ask again.", to: approval };
    case "submission_received":
      return { title: `${name} is waiting for your review`, about: `Approve this ${what} or decline it.`, to: sent };
    case "submission_approved":
      return { title: `${name} was approved`, about: `Your ${what} is on the list now.`, to: sent };
    case "submission_declined":
      return { title: `${name} was declined`, about: "Read why. You can change it and send it again.", to: sent };
    case "scan_done":
      return {
        title: address
          ? `The live address of ${app} was checked`
          : outside
            ? `Your own scanner sent results for ${app}`
            : `${app} was scanned`,
        about: n.counts ? `${n.counts.opened} new and ${n.counts.resolved} fixed.` : "See what it found.",
        to: scan,
      };
    case "scan_failed":
      return address
        ? { title: `${app}'s live address couldn't be checked fully`, about: "See what went wrong.", to: scan }
        : outside
          ? {
              title: `Results sent for ${app} aren't complete`,
              about: "See what's missing, then send them again.",
              to: scan,
            }
          : { title: `The scan of ${app} failed`, about: "See what went wrong, then scan again.", to: scan };
    case "app_assigned":
      return {
        title: `You own ${app} now`,
        about: "Check its details and findings.",
        to: n.app ? { to: "/apps/$id", params: { id: n.app.id } } : { to: "/apps" },
      };
    case "app_review_soon":
    case "app_review_due":
    case "app_review_late":
      return {
        title: `Is ${app} still needed?`,
        about: [
          ASKED_BECAUSE[n.detail ?? ""],
          n.type === "app_review_soon" ? "Answer within two weeks." : "The answer is due.",
        ]
          .filter(Boolean)
          .join(" "),
        to: n.app ? { to: "/apps/$id", params: { id: n.app.id } } : { to: "/apps" },
      };
    case "apps_need_owner":
      return {
        title: `${plural(Number(n.detail), "app")} ${n.detail === "1" ? "needs" : "need"} an owner`,
        about: "The person who owned them was removed. Choose who takes over.",
        // Without modules, Apps is the home page.
        to: { to: modulesOn() ? "/apps" : "/", hash: "needs-owner" },
      };
    case "member_joined":
      return { title: `${n.detail} joined`, about: "They accepted your invitation.", to: { to: "/members" } };
    case "join_requested":
      return { title: `${n.detail} wants to join`, about: "Let them in or turn them down.", to: { to: "/members" } };
    case "request_received":
      return { title: `Someone asked for ${idea}`, about: "Accept it, ask a question or decline it.", to: request };
    case "request_answered":
      return { title: `There's an answer about ${idea}`, about: "Read it, then decide on the request.", to: request };
    case "request_asked":
      return { title: `A question about ${idea}`, about: "Answer it, so a reviewer can decide.", to: request };
    case "request_accepted":
      return { title: `${idea} was accepted`, about: "You can build it and add it to Palouse.", to: request };
    case "request_declined":
      return { title: `${idea} was declined`, about: "Read why. You can change it and send it again.", to: request };
    case "ai_request_received":
      return {
        title: `${tool} needs your decision`,
        about: "Someone asked for this AI tool. Approve it, ask for changes or reject it.",
        to: aiRequest,
      };
    case "ai_request_comment":
      return { title: `There's a comment on ${tool}`, about: "Read it, and answer if it's a question.", to: aiRequest };
    case "ai_request_changes":
      return { title: `${tool} needs changes`, about: "Read what to change, then send it again.", to: aiRequest };
    case "ai_request_approved":
      return { title: `${tool} was approved`, about: "Check if there are conditions.", to: aiRequest };
    case "ai_request_rejected":
      return { title: `${tool} was rejected`, about: "Read why.", to: aiRequest };
    case "connection_removed":
      return {
        title: `Palouse lost access to ${n.detail} on GitHub`,
        about: "It was uninstalled or paused there. Connect it again to go on scanning its private repos.",
        to: { to: "/apps/new" },
      };
    case "role_changed":
      return {
        title: `You're ${n.detail === "admin" ? "an" : "a"} ${n.detail} now`,
        about: "An admin changed your role.",
        to: { to: "/organization" },
      };
  }
}

export function Bell() {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [failed, setFailed] = useState<string>();
  const { data } = useQuery({
    ...queries.notifications,
    // Otherwise it's read again when the person comes back or changes page, so an idle server can sleep.
    refetchInterval: (q) => (q.state.data?.waiting ? 5_000 : false),
  });
  const unread = data?.unread ?? 0;

  async function open() {
    setFailed(undefined);
    try {
      const now = await queryClient.fetchQuery({ ...queries.notifications, staleTime: 0 });
      if (!now.unread) return;
      const ids = now.notifications.filter((n) => !n.read).map((n) => n.id);
      // Only what's on screen, unless there are more than the list holds.
      await api.readNotifications(ids.length < now.unread ? undefined : ids);
      // The dots stay until the list is read again, to show what's new.
      queryClient.setQueryData(queries.notifications.queryKey, { ...now, unread: 0 });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : "Something went wrong. Try again.");
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn bell"
        popoverTarget={id}
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
      >
        <Icon name="bell" size={18} />
        {unread > 0 && (
          <span className="bell-count" aria-hidden="true">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Notifications"
        className="news"
        onToggle={(e) => {
          if (e.newState !== "open") return;
          close.current?.focus();
          void open();
        }}
      >
        <div className="flex items-center gap-3 border-b border-(--line) py-2 pr-2 pl-4">
          <h2 className="flex-1">Notifications</h2>
          <button ref={close} type="button" className="btn" popoverTarget={id} popoverTargetAction="hide">
            Close
          </button>
        </div>
        {failed && <Alert>{failed}</Alert>}
        {data?.notifications.length === 0 && (
          <p className="p-4">
            Nothing yet. You'll hear here when a scan finishes, an app becomes yours or something needs your review.
          </p>
        )}
        <ul>
          {data?.notifications.map((n) => {
            const { title, about, to } = news(n);
            return (
              <li key={n.id} className="border-b border-(--line) last:border-0">
                <Link {...to} className="finding-row" onClick={() => panel.current?.hidePopover()}>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold [overflow-wrap:anywhere]">{title}</span>
                    <span>{about}</span>
                    <span className="small muted">{formatMoment(n.createdAt)}</span>
                  </span>
                  {!n.read && <span className="pill pill-ok">New</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
      <span role="status" className="sr-only">
        {unread > 0 && plural(unread, "unread notification")}
      </span>
    </>
  );
}
