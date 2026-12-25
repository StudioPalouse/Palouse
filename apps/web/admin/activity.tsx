import type { StaffAction } from "@palouse/schemas";
import { Alert, Loading } from "@palouse/ui";
import { useQuery } from "@tanstack/react-query";
import { formatMoment } from "../src/format.ts";
import { queries } from "./api.ts";
import { Go, PageHeader } from "./layout.tsx";

const ACTIONS: Record<string, string> = {
  "organization.suspended": "suspended",
  "organization.resumed": "opened again",
  "organization.restored": "restored",
  "organization.domain_released": "released the domain of",
  "member.two_step_reset": "reset two-step sign-in for",
  "member.signed_out": "signed out",
  "staff.added": "gave access to",
  "staff.removed": "removed access from",
};

export function ActionList({ actions, link }: { actions: StaffAction[]; link?: boolean }) {
  return (
    <ol>
      {actions.map((a) => (
        <li key={a.id} className="flex flex-col gap-0.5 border-t border-(--line) px-4 py-3 [overflow-wrap:anywhere]">
          <p>
            <strong className="font-semibold">{a.staffName}</strong> {ACTIONS[a.action] ?? a.action}{" "}
            {link && a.organizationId ? (
              <Go to="/organizations/$id" params={{ id: a.organizationId }} className="font-semibold">
                {a.target}
              </Go>
            ) : (
              <strong className="font-semibold">{a.target}</strong>
            )}
          </p>
          {a.reason && <p className="small">{a.reason}</p>}
          <time className="small muted" dateTime={a.at}>
            {formatMoment(a.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}

export function Activity() {
  const { data, error } = useQuery(queries.actions);
  return (
    <>
      <PageHeader title="Activity" sub="The last 100 changes staff made. Nobody can edit this from here." />
      {error ? (
        <Alert>{error.message}</Alert>
      ) : data ? (
        <div className="card overflow-hidden *:-mt-px">
          <ActionList actions={data} link />
        </div>
      ) : (
        <Loading />
      )}
    </>
  );
}
