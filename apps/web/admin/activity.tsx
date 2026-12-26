import type { StaffAction } from "@palouse/schemas";
import { Alert, Loading } from "@palouse/ui";
import { useQuery } from "@tanstack/react-query";
import { formatMoment, plural } from "../src/format.ts";
import { queries } from "./api.ts";
import { Go, PageHeader, Section } from "./layout.tsx";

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

const JOBS: Record<string, string> = { clean_up: "Daily clean-up" };

/** Work that Palouse does by itself. Only whether it worked, not what it was about. */
function Jobs() {
  const { data, error } = useQuery(queries.jobs);
  if (error) return <Alert>{error.message}</Alert>;
  if (!data) return null;
  return (
    <>
      {data.late > 0 && (
        <Alert>
          {plural(data.late, "background job")} should have started over an hour ago. Check that the server is running
          and that its wake-up works.
        </Alert>
      )}
      <Section title="Failed background jobs" empty={!data.failed.length && "None failed in the last 90 days."}>
        <ul>
          {data.failed.map((j) => (
            <li
              key={j.id}
              className="flex flex-col gap-0.5 border-t border-(--line) px-4 py-3 [overflow-wrap:anywhere]"
            >
              <p>
                <strong className="font-semibold">{JOBS[j.type] ?? j.type}</strong>
                {j.organization && (
                  <>
                    {" for "}
                    <Go to="/organizations/$id" params={{ id: j.organization.id }} className="font-semibold">
                      {j.organization.name}
                    </Go>
                  </>
                )}
              </p>
              <p className="small muted">
                Stopped after {plural(j.attempts, "try", "tries")}, {formatMoment(j.failedAt)}
              </p>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}

export function Activity() {
  const { data, error } = useQuery(queries.actions);
  return (
    <>
      <PageHeader title="Activity" sub="Background jobs that failed, and the last 100 changes staff made." />
      <Jobs />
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
