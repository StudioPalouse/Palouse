import {
  type AiDetails,
  type AiProfile,
  type AiTool,
  CAPABILITY_RULINGS,
  type CapabilityRuling,
  type PersonRef,
  RISK_LEVELS,
  type RiskLevel,
  ROLLOUT_STATUSES,
  type RolloutStatus,
} from "@palouse/schemas";
import { Alert, SelectField, TextArea, TextField } from "@palouse/ui";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { api, queries } from "../api.ts";
import {
  CAPABILITY_RULING_LABEL,
  formatDay,
  formatPlainDay,
  LIFECYCLE_LABEL,
  plural,
  RISK_LEVEL_LABEL,
  ROLLOUT_STATUS_LABEL,
} from "../format.ts";
import { PageHeader } from "../layout.tsx";
import { AiRequestRow, Risk } from "./ai-requests.tsx";
import { Linked, Listing, Row, textIn } from "./directory.tsx";
import { Behind, SmallForm, useChange } from "./system.tsx";

const percent = (share: number) => `${Math.round(share * 100)}%`;
/** Where the person is, written as 2026-12-31. */
const today = () => new Date().toLocaleDateString("en-CA");

const aboutTool = (t: AiTool) =>
  [
    t.vendorName,
    LIFECYCLE_LABEL[t.lifecycle],
    t.capabilities.approved > 0 && plural(t.capabilities.approved, "approved use"),
    t.capabilities.restricted > 0 && `${t.capabilities.restricted} restricted`,
    t.capabilities.prohibited > 0 && `${t.capabilities.prohibited} prohibited`,
    t.usage &&
      `${t.usage.activeUsers} using it${t.adoption === null ? "" : `, ${percent(t.adoption)} of those expected`}`,
    t.teams.adopted > 0 && `adopted by ${plural(t.teams.adopted, "team")}`,
    t.teams.piloting > 0 && `${plural(t.teams.piloting, "team")} piloting`,
    t.overdue && t.reviewDue ? `due for another look since ${formatPlainDay(t.reviewDue)}` : null,
  ]
    .filter(Boolean)
    .join(", ");

export function AiTools() {
  const { tools, summary } = useSuspenseQuery(queries.aiTools).data;
  const counts: [string, string | number, string?][] = [
    ["AI tools", tools.length],
    ["Uses allowed", summary.capabilities],
    ["Open requests", summary.openRequests],
    ["Days to decide", summary.daysToDecide ?? "None yet"],
    ["Average adoption", summary.adoption === null ? "None yet" : percent(summary.adoption)],
    ["Due for another look", summary.overdue],
  ];
  return (
    <>
      <PageHeader title="AI tools" sub="What your organization has approved, what it may be used for, and who uses it.">
        <Link to="/requests" className="btn">
          See requests
        </Link>
        <Link to="/requests/ai/new" className="btn btn-primary">
          Ask for an AI tool
        </Link>
      </PageHeader>
      <ul
        className="card grid grid-cols-2 overflow-hidden sm:grid-cols-[repeat(auto-fit,minmax(130px,1fr))]"
        aria-label="Counts"
      >
        {counts.map(([label, n]) => (
          <li key={label} className="flex flex-col px-4 py-3">
            <span className="text-[22px] leading-7 font-semibold tabular-nums">{n}</span>
            <span className="small muted">{label}</span>
          </li>
        ))}
      </ul>
      <Listing
        items={tools}
        what="AI tools"
        text={(t) => [t.name, t.vendorName].join(" ")}
        row={(t) => (
          <Row
            key={t.id}
            to="/systems/$id"
            params={{ id: t.id }}
            name={t.name}
            about={aboutTool(t)}
            end={<Risk level={t.riskLevel} />}
          />
        )}
        empty={
          'No AI tools yet. Approved requests show up here. To list one you already use, open its system and choose "Add to AI tools".'
        }
      />
    </>
  );
}

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex min-w-0 flex-col gap-2">
    <h2 className="px-1">{title}</h2>
    <div className="card flex flex-col items-start gap-3 p-5 *:max-w-full">{children}</div>
  </section>
);

/** On a system's page. Nothing for most people, unless it's an AI tool or someone asked for one there. */
export function AiGovernance({ system }: { system: PersonRef }) {
  const { data } = useSuspenseQuery(queries.systemAi(system.id));
  if (!data.profile && !data.canEdit && !data.requests.length) return null;
  return (
    <>
      <Part title="AI governance">
        {data.profile ? (
          <Profile id={system.id} profile={data.profile} canEdit={data.canEdit} />
        ) : (
          <>
            <p>This isn't on the list of AI tools. {data.canEdit && "Add it if people use AI in it."}</p>
            {data.canEdit && (
              <Behind label="Add to AI tools">{(close) => <ProfileForm id={system.id} close={close} />}</Behind>
            )}
          </>
        )}
      </Part>
      {data.profile && (
        <>
          <Uses id={system.id} data={data} />
          <Usage id={system.id} data={data} />
          <Rollout id={system.id} data={data} />
        </>
      )}
      {data.requests.length > 0 && (
        <Linked title="AI tool requests" empty="">
          {data.requests.map((r) => (
            <AiRequestRow key={r.id} request={r} />
          ))}
        </Linked>
      )}
    </>
  );
}

function Profile({ id, profile, canEdit }: { id: string; profile: AiProfile; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const remove = useChange(() => api.removeAiProfile(id));
  if (editing) return <ProfileForm id={id} profile={profile} close={() => setEditing(false)} />;
  const { reviewDue } = profile;
  return (
    <>
      <dl className="facts">
        <dt>Risk level</dt>
        <dd>
          <Risk level={profile.riskLevel} />
        </dd>
        <dt>Approved</dt>
        <dd>{profile.approvedAt ? formatDay(profile.approvedAt) : "Added without a request"}</dd>
        <dt>Look again by</dt>
        <dd>
          {reviewDue ? formatPlainDay(reviewDue) : "Not set"}
          {reviewDue && reviewDue < today() && <strong className="font-semibold">, and that's overdue</strong>}
        </dd>
        <dt>Expected users</dt>
        <dd>{profile.expectedUsers ?? "Not set"}</dd>
        {profile.conditions && (
          <>
            <dt>Conditions</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{profile.conditions}</dd>
          </>
        )}
        {profile.notes && (
          <>
            <dt>Notes</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{profile.notes}</dd>
          </>
        )}
      </dl>
      {canEdit && (
        <div className="flex w-full flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Edit AI details
          </button>
          <Behind label="Take off the list">
            {(close) => (
              <SmallForm save={remove} action="Take it off" onCancel={close} onSubmit={() => remove.mutate(undefined)}>
                <p>It won't be on the list of AI tools. If you add it again, its uses, usage and teams come back.</p>
              </SmallForm>
            )}
          </Behind>
        </div>
      )}
    </>
  );
}

const number = (form: FormData, name: string) => (textIn(form, name) ? Number(textIn(form, name)) : null);

function ProfileForm({ id, profile, close }: { id: string; profile?: AiProfile; close: () => void }) {
  const save = useChange(
    (form: FormData) =>
      api.saveAiProfile(id, {
        riskLevel: textIn(form, "riskLevel") as RiskLevel,
        reviewDue: textIn(form, "reviewDue") || null,
        expectedUsers: number(form, "expectedUsers"),
        conditions: textIn(form, "conditions"),
        notes: textIn(form, "notes"),
      }),
    close,
  );
  return (
    <SmallForm save={save} action={profile ? "Save" : "Add to AI tools"} onCancel={close} onSubmit={save.mutate}>
      <SelectField label="Risk level" name="riskLevel" defaultValue={profile?.riskLevel ?? "medium"}>
        {RISK_LEVELS.map((r) => (
          <option key={r} value={r}>
            {RISK_LEVEL_LABEL[r]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Look again by"
        name="reviewDue"
        type="date"
        defaultValue={profile?.reviewDue ?? ""}
        hint="When someone should check that it's still fine to use"
      />
      <TextField
        label="Expected users"
        name="expectedUsers"
        type="number"
        inputMode="numeric"
        min={0}
        defaultValue={profile?.expectedUsers ?? ""}
        hint="Adoption is measured against this when nobody records seats."
      />
      <TextArea
        label="Conditions"
        name="conditions"
        rows={2}
        maxLength={5000}
        defaultValue={profile?.conditions}
        hint="For everything it's used for. Each use can have its own."
        placeholder="No customer data. A person checks before anything is sent."
      />
      <TextArea label="Notes" name="notes" rows={2} maxLength={5000} defaultValue={profile?.notes} />
    </SmallForm>
  );
}

type Use = AiDetails["capabilities"][number];

function Uses({ id, data }: { id: string; data: AiDetails }) {
  return (
    <Part title="What it may be used for">
      {data.capabilities.length === 0 && <p>Nobody has said yet.</p>}
      {data.capabilities.length > 0 && (
        <ul className="w-full" aria-label="What it may be used for">
          {data.capabilities.map((c) => (
            <UseRow key={c.id} id={id} use={c} canEdit={data.canEdit} />
          ))}
        </ul>
      )}
      {data.canEdit && <Behind label="Add a use">{(close) => <UseForm id={id} close={close} />}</Behind>}
    </Part>
  );
}

const TONE: Record<CapabilityRuling, string> = { approved: "ok", restricted: "medium", prohibited: "critical" };
const LINE = "border-b border-(--line) py-3 first:pt-0 last:border-0 last:pb-0";

function UseRow({ id, use, canEdit }: { id: string; use: Use; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const remove = useChange(() => api.removeCapability(id, use.id));
  if (editing) {
    return (
      <li className={LINE}>
        <UseForm id={id} use={use} close={() => setEditing(false)} />
      </li>
    );
  }
  return (
    <li className={`flex flex-col items-start gap-2 ${LINE}`}>
      <div className="flex w-full flex-wrap items-start gap-x-3 gap-y-1">
        <span className="min-w-0 flex-[1_1_200px] font-semibold [overflow-wrap:anywhere]">{use.name}</span>
        <span className={`pill pill-${TONE[use.ruling]}`}>{CAPABILITY_RULING_LABEL[use.ruling]}</span>
      </div>
      {use.notes && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{use.notes}</p>}
      {use.requestId && (
        <Link to="/requests/ai/$id" params={{ id: use.requestId }} className="small inline-flex min-h-6 items-center">
          See the request
        </Link>
      )}
      {remove.error && <Alert>{remove.error.message}</Alert>}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" aria-label={`Edit ${use.name}`} onClick={() => setEditing(true)}>
            Edit
          </button>
          <button
            type="button"
            className="btn"
            aria-label={`Remove ${use.name}`}
            disabled={remove.isPending}
            onClick={() => remove.mutate(undefined)}
          >
            Remove
          </button>
        </div>
      )}
    </li>
  );
}

function UseForm({ id, use, close }: { id: string; use?: Use; close: () => void }) {
  const save = useChange((form: FormData) => {
    const input = {
      name: textIn(form, "name"),
      ruling: textIn(form, "ruling") as CapabilityRuling,
      notes: textIn(form, "notes"),
    };
    return use ? api.updateCapability(id, use.id, input) : api.addCapability(id, input);
  }, close);
  return (
    <SmallForm save={save} action={use ? "Save" : "Add use"} onCancel={close} onSubmit={save.mutate}>
      <TextField
        label="Use"
        name="name"
        defaultValue={use?.name}
        maxLength={300}
        autoComplete="off"
        required
        placeholder="Draft replies to customers"
      />
      <SelectField label="Is it allowed?" name="ruling" defaultValue={use?.ruling ?? "approved"}>
        {CAPABILITY_RULINGS.map((r) => (
          <option key={r} value={r}>
            {CAPABILITY_RULING_LABEL[r]}
          </option>
        ))}
      </SelectField>
      <TextArea
        label="Notes"
        name="notes"
        rows={2}
        maxLength={5000}
        defaultValue={use?.notes}
        hint="If it's restricted, say what people have to keep to."
      />
    </SmallForm>
  );
}

function Usage({ id, data }: { id: string; data: AiDetails }) {
  const [all, setAll] = useState(false);
  const shown = all ? data.usage : data.usage.slice(0, 6);
  const most = Math.max(1, ...data.usage.map((u) => Math.max(u.activeUsers, u.licensedSeats ?? 0)));
  return (
    <Part title="How much it's used">
      {data.usage.length === 0 && <p>No numbers yet.</p>}
      {data.adoption !== null && <p>{percent(data.adoption)} of the people it's meant for use it.</p>}
      {shown.length > 0 && (
        <ul className="w-full" aria-label="How much it's used">
          {shown.map((u) => (
            <li key={u.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 ${LINE}`}>
              <div className="min-w-0 flex-[1_1_200px]">
                <div>
                  <strong className="font-semibold tabular-nums">{u.activeUsers}</strong> using it
                  {u.licensedSeats !== null && ` of ${plural(u.licensedSeats, "seat")}`}
                </div>
                <div className="small muted">{formatPlainDay(u.day)}</div>
                {/* The same numbers as a picture, drawn against the largest one. */}
                <div
                  aria-hidden="true"
                  className="mt-1.5 h-1.5 rounded-(--radius-control) bg-(--sunken)"
                  style={{ width: `${((u.licensedSeats ?? most) / most) * 100}%` }}
                >
                  <div
                    className="h-full rounded-(--radius-control) bg-(--primary)"
                    style={{ width: `${Math.min(1, u.activeUsers / (u.licensedSeats || most)) * 100}%` }}
                  />
                </div>
              </div>
              {data.canEdit && <RemoveUsage id={id} usageId={u.id} day={formatPlainDay(u.day)} />}
            </li>
          ))}
        </ul>
      )}
      {data.usage.length > shown.length && (
        <button type="button" className="btn" onClick={() => setAll(true)}>
          Show older
        </button>
      )}
      {data.canEdit && <Behind label="Record usage">{(close) => <UsageForm id={id} close={close} />}</Behind>}
    </Part>
  );
}

function RemoveUsage({ id, usageId, day }: { id: string; usageId: string; day: string }) {
  const remove = useChange(() => api.removeAiUsage(id, usageId));
  return (
    <>
      <button
        type="button"
        className="btn"
        aria-label={`Remove the numbers from ${day}`}
        disabled={remove.isPending}
        onClick={() => remove.mutate(undefined)}
      >
        Remove
      </button>
      {remove.error && <Alert>{remove.error.message}</Alert>}
    </>
  );
}

function UsageForm({ id, close }: { id: string; close: () => void }) {
  const save = useChange(
    (form: FormData) =>
      api.recordAiUsage(id, {
        day: textIn(form, "day"),
        activeUsers: Number(textIn(form, "activeUsers")),
        licensedSeats: number(form, "licensedSeats"),
      }),
    close,
  );
  return (
    <SmallForm save={save} action="Save usage" onCancel={close} onSubmit={save.mutate}>
      <TextField
        label="Date"
        name="day"
        type="date"
        defaultValue={today()}
        required
        hint="Saving the same date again replaces its numbers."
      />
      <TextField label="People using it" name="activeUsers" type="number" inputMode="numeric" min={0} required />
      <TextField
        label="Seats you pay for"
        name="licensedSeats"
        type="number"
        inputMode="numeric"
        min={0}
        hint="Leave this empty if there aren't any."
      />
    </SmallForm>
  );
}

function Rollout({ id, data }: { id: string; data: AiDetails }) {
  const started = data.rollouts.filter((r) => r.status !== "not_started");
  if (!data.rollouts.length) {
    if (!data.canEdit) return null;
    return (
      <Part title="Teams">
        <p>
          <Link to="/teams">Add your teams</Link> to keep track of who has started using it.
        </p>
      </Part>
    );
  }
  return (
    <Part title="Teams">
      {started.length === 0 && <p>No team has started using it yet.</p>}
      {started.length > 0 && (
        <ul className="w-full" aria-label="Teams">
          {started.map((r) => (
            <li key={r.team.id} className={`flex flex-wrap items-baseline gap-x-3 ${LINE}`}>
              <Link to="/teams/$id" params={{ id: r.team.id }} className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {r.team.name}
              </Link>
              <span>
                {ROLLOUT_STATUS_LABEL[r.status]}
                {r.adoptedAt && r.status === "adopted" && `, ${formatDay(r.adoptedAt)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.canEdit && (
        <Behind label="Set a team's progress">
          {(close) => <RolloutForm id={id} rollouts={data.rollouts} close={close} />}
        </Behind>
      )}
    </Part>
  );
}

function RolloutForm({ id, rollouts, close }: { id: string; rollouts: AiDetails["rollouts"]; close: () => void }) {
  const [team, setTeam] = useState("");
  const [status, setStatus] = useState<RolloutStatus>("piloting");
  const save = useChange(() => api.setAiRollout(id, team, status), close);
  return (
    <SmallForm save={save} action="Save" onCancel={close} onSubmit={() => save.mutate(undefined)}>
      <SelectField
        label="Team"
        value={team}
        required
        onChange={(e) => {
          setTeam(e.target.value);
          const now = rollouts.find((r) => r.team.id === e.target.value)?.status;
          if (now && now !== "not_started") setStatus(now);
        }}
      >
        <option value="">Choose one</option>
        {rollouts.map((r) => (
          <option key={r.team.id} value={r.team.id}>
            {r.team.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="Progress" value={status} onChange={(e) => setStatus(e.target.value as RolloutStatus)}>
        {ROLLOUT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {ROLLOUT_STATUS_LABEL[s]}
          </option>
        ))}
      </SelectField>
    </SmallForm>
  );
}
