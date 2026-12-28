import {
  type CouncilStage,
  RISK_LEVELS,
  type RiskLevel,
  STAGE_RULES,
  STAGES_MAX,
  type StageRule,
} from "@palouse/schemas";
import { Alert, SelectField, TextArea, TextField } from "@palouse/ui";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries } from "../api.ts";
import { STAGE_RULE_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { textIn } from "./directory.tsx";
import { PickMany } from "./review.tsx";
import { Behind, SmallForm, useChange } from "./system.tsx";

const WHICH: Record<RiskLevel, string> = {
  low: "Every request",
  medium: "Medium and high risk",
  high: "High risk only",
};

/** Who decides on AI tools, in which order. Everyone can see it, and admins change it. */
export function Council() {
  const { org } = useMe();
  const { data: stages } = useSuspenseQuery(queries.council);
  const isAdmin = org.role === "admin";
  const order = useChange((ids: string[]) => api.orderStages(ids));
  const move = (from: number, to: number) => {
    const ids = stages.map((s) => s.id);
    ids.splice(to, 0, ...ids.splice(from, 1));
    order.mutate(ids);
  };
  return (
    <>
      <PageHeader
        back={<Back to="/organization">Organization</Back>}
        title="AI council"
        sub="The people who decide which AI tools your organization uses."
      />
      <section className="card flex max-w-[720px] flex-col gap-2 p-5">
        <h2>How it works</h2>
        <ul className="flex list-disc flex-col gap-1 pl-5">
          <li>A request goes through the stages in order, and skips the ones meant for more risk.</li>
          <li>Nobody decides on their own request, unless they're the only admin and nobody else can.</li>
          <li>If a stage has nobody to decide, or a request skips every stage, an admin decides.</li>
          <li>People on the council need two-step sign-in.</li>
        </ul>
      </section>
      {order.error && <Alert>{order.error.message}</Alert>}
      {stages.length === 0 ? (
        <p className="card max-w-[720px] p-5">There are no stages yet, so an admin decides on every request.</p>
      ) : (
        <ol className="card max-w-[720px]" aria-label="Stages">
          {stages.map((s, i) => (
            <Stage
              key={s.id}
              stage={s}
              isAdmin={isAdmin}
              busy={order.isPending}
              {...(i > 0 ? { up: () => move(i, i - 1) } : {})}
              {...(i < stages.length - 1 ? { down: () => move(i, i + 1) } : {})}
            />
          ))}
        </ol>
      )}
      {isAdmin && stages.length < STAGES_MAX && (
        <section className="card flex max-w-[720px] flex-col items-start gap-3 p-5">
          <h2>Add a stage</h2>
          <p>For example security, legal or a data owner. It goes last, and you can move it.</p>
          <Behind label="Add stage">{(close) => <StageForm close={close} />}</Behind>
        </section>
      )}
    </>
  );
}

function Stage({
  stage,
  isAdmin,
  busy,
  up,
  down,
}: {
  stage: CouncilStage;
  isAdmin: boolean;
  busy: boolean;
  up?: () => void;
  down?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const remove = useChange(() => api.deleteStage(stage.id));
  return (
    <li className="flex flex-col items-start gap-3 border-b border-(--line) p-5 *:max-w-full last:border-0">
      <h2 className="[overflow-wrap:anywhere]">{stage.name}</h2>
      {editing ? (
        <StageForm stage={stage} close={() => setEditing(false)} />
      ) : (
        <>
          {stage.description && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{stage.description}</p>}
          <dl className="facts">
            <dt>Decides on</dt>
            <dd>{WHICH[stage.lowestRisk]}</dd>
            <dt>People</dt>
            <dd className="[overflow-wrap:anywhere]">
              {stage.members.map((m) => m.name).join(", ") || "Nobody, so an admin decides"}
            </dd>
            {stage.members.length > 1 && (
              <>
                <dt>To pass</dt>
                <dd>{STAGE_RULE_LABEL[stage.rule]}</dd>
              </>
            )}
          </dl>
          {isAdmin && (
            <div className="flex w-full flex-wrap gap-2">
              <button type="button" className="btn" aria-label={`Edit ${stage.name}`} onClick={() => setEditing(true)}>
                Edit
              </button>
              {up && (
                <button type="button" className="btn" aria-label={`Move ${stage.name} up`} disabled={busy} onClick={up}>
                  Move up
                </button>
              )}
              {down && (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Move ${stage.name} down`}
                  disabled={busy}
                  onClick={down}
                >
                  Move down
                </button>
              )}
              <Behind label="Delete">
                {(close) => (
                  <SmallForm
                    save={remove}
                    action="Delete stage"
                    onCancel={close}
                    onSubmit={() => remove.mutate(undefined)}
                  >
                    <p>Requests waiting in {stage.name} go to the admins. What it already decided stays.</p>
                  </SmallForm>
                )}
              </Behind>
            </div>
          )}
        </>
      )}
    </li>
  );
}

function StageForm({ stage, close }: { stage?: CouncilStage; close: () => void }) {
  const { data: members, error } = useQuery(queries.members);
  const [memberIds, setMemberIds] = useState(() => stage?.members.map((m) => m.id) ?? []);
  const save = useChange((form: FormData) => {
    const input = {
      name: textIn(form, "name"),
      description: textIn(form, "description"),
      lowestRisk: textIn(form, "lowestRisk") as RiskLevel,
      rule: textIn(form, "rule") as StageRule,
      memberIds,
    };
    return stage ? api.updateStage(stage.id, input) : api.createStage(input);
  }, close);
  return (
    <SmallForm save={save} action={stage ? "Save" : "Add stage"} onCancel={close} onSubmit={save.mutate}>
      <TextField
        label="Name"
        name="name"
        defaultValue={stage?.name}
        maxLength={120}
        autoComplete="off"
        placeholder="Security"
        required
      />
      <TextArea
        label="What it checks"
        name="description"
        rows={2}
        maxLength={1000}
        defaultValue={stage?.description}
        placeholder="Where the data goes, and who can see it"
      />
      <SelectField label="Decides on" name="lowestRisk" defaultValue={stage?.lowestRisk ?? "low"}>
        {RISK_LEVELS.map((r) => (
          <option key={r} value={r}>
            {WHICH[r]}
          </option>
        ))}
      </SelectField>
      {error && <Alert>{error.message}</Alert>}
      <PickMany
        label="People"
        hint="Anyone who can sign in here. They'll need two-step sign-in."
        none="Everyone is in it"
        options={members?.map((m) => ({ ...m, about: m.email })) ?? []}
        chosen={memberIds}
        onChange={setMemberIds}
      />
      <SelectField
        label="If there's more than one person"
        name="rule"
        defaultValue={stage?.rule ?? "any"}
        hint="Changing this doesn't change requests that already started."
      >
        {STAGE_RULES.map((r) => (
          <option key={r} value={r}>
            {STAGE_RULE_LABEL[r]}
          </option>
        ))}
      </SelectField>
    </SmallForm>
  );
}
