import {
  AI_REQUEST_KINDS,
  type AiEventType,
  type AiRequest,
  type AiRequestDetail,
  type AiRequestKind,
  type AiRequestStatus,
  type AppRequest,
  assessRisk,
  type CreateAiRequestInput,
  type DecideAiRequestInput,
  RISK_QUESTIONS,
  type RiskAnswers,
  type RiskLevel,
  type RiskQuestion,
  TRAINING_ANSWERS,
  TRAINING_QUESTION,
  type TrainingAnswer,
} from "@palouse/schemas";
import { Alert, Icon, type IconName, RequiredNote, SelectField, Severity, TextArea, TextField } from "@palouse/ui";
import { type UseMutationResult, useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ApiError, api, modulesOn, queries, queryClient } from "../api.ts";
import {
  AI_REQUEST_KIND_LABEL,
  AI_REQUEST_STATUS_LABEL,
  AI_STEP_STATUS_LABEL,
  formatDay,
  formatMoment,
  STAGE_RULE_LABEL,
  TRAINING_ANSWER_LABEL,
} from "../format.ts";
import { Back, needsYou, PageHeader, useMe } from "../layout.tsx";
import { textIn } from "./directory.tsx";
import { RequestStatus } from "./requests.tsx";
import { Behind, Card, Out, SmallForm } from "./system.tsx";
import { VendorField } from "./vendor-field.tsx";

/** AI tools have a risk level. Apps have a risk tier, which is something else. */
export const Risk = ({ level }: { level: RiskLevel }) => <Severity level={level} what="risk" />;

const LOOK: Record<AiRequestStatus, [tone: string, icon: IconName]> = {
  in_review: ["medium", "wait"],
  changes_requested: ["medium", "wait"],
  approved: ["ok", "ok"],
  rejected: ["muted", "block"],
  withdrawn: ["muted", "block"],
};
function AiRequestStatusPill({ request }: { request: AiRequest }) {
  const [tone, icon] = LOOK[request.status];
  const yours = request.waitsForYou && (request.status === "in_review" ? "Needs your decision" : "Needs your changes");
  return (
    <span className={`pill pill-${tone} whitespace-normal`}>
      <Icon name={icon} size={14} />
      {yours || AI_REQUEST_STATUS_LABEL[request.status]}
    </span>
  );
}

export const AiRequestRow = ({ request: r }: { request: AiRequest }) => (
  <li className="border-b border-(--line) last:border-0">
    <Link to="/requests/ai/$id" params={{ id: r.id }} className="finding-row flex-wrap">
      <span className="flex min-w-0 flex-[1_1_220px] flex-col">
        <span className="font-semibold [overflow-wrap:anywhere]">{r.title}</span>
        <span className="[overflow-wrap:anywhere]">{r.capability}</span>
        <span className="small muted [overflow-wrap:anywhere]">
          {[
            r.kind === "new_tool"
              ? "New AI tool"
              : `${r.kind === "agent" ? "Agent" : "AI feature"}${r.system ? ` in ${r.system.name}` : ""}`,
            `asked for by ${r.isYours ? "you" : r.requestedBy} on ${formatDay(r.createdAt)}`,
            r.team?.name,
            r.stage,
          ]
            .filter(Boolean)
            .join(", ")}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-3">
        <Risk level={r.riskLevel} />
        <AiRequestStatusPill request={r} />
      </span>
    </Link>
  </li>
);
const AppRequestRow = ({ request: r }: { request: AppRequest }) => (
  <li className="border-b border-(--line) last:border-0">
    <Link to="/apps/requests/$id" params={{ id: r.id }} className="finding-row flex-wrap">
      <span className="flex min-w-0 flex-[1_1_220px] flex-col">
        <span className="font-semibold [overflow-wrap:anywhere]">{r.name}</span>
        <span className="small muted [overflow-wrap:anywhere]">
          New app, asked for by {r.isYours ? "you" : r.requestedBy}
        </span>
      </span>
      <RequestStatus request={r} />
    </Link>
  </li>
);

const FILTERS = { all: "All", you: "Waiting for you", ai: "AI tools", apps: "Apps" } as const;

/** Requests for apps and for AI tools, newest first. */
export function Requests() {
  const { org } = useMe();
  const withAi = modulesOn("ai");
  const { data: ai = [] } = useQuery({ ...queries.aiRequests, enabled: withAi });
  const { data: apps } = useSuspenseQuery(queries.requests);
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all");
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const all = [
    ...ai.map((r) => ({
      type: "ai" as const,
      request: r,
      at: r.createdAt,
      yours: r.waitsForYou,
      text: [
        r.title,
        r.vendor,
        r.capability,
        r.system?.name,
        r.team?.name,
        r.requestedBy,
        AI_REQUEST_STATUS_LABEL[r.status],
      ],
    })),
    ...apps.map((r) => ({
      type: "apps" as const,
      request: r,
      at: r.createdAt,
      yours: needsYou(r, org.role),
      text: [r.name, r.purpose, r.requestedBy],
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const shown = all
    .filter((r) => filter === "all" || (filter === "you" ? r.yours : r.type === filter))
    .filter((r) => r.text.join(" ").toLowerCase().includes(wanted));
  return (
    <>
      <PageHeader
        title="Requests"
        sub={
          withAi
            ? "New apps and AI tools that people asked for. Look here before you ask for one, in case someone already has."
            : "New apps that people asked for. Ask before you build one."
        }
      >
        <Link to="/apps/requests/new" className={withAi ? "btn" : "btn btn-primary"}>
          Ask for a new app
        </Link>
        {withAi && (
          <Link to="/requests/ai/new" className="btn btn-primary">
            Ask for an AI tool
          </Link>
        )}
      </PageHeader>
      {all.length === 0 ? (
        <p className="card p-5">Nobody has asked for anything yet.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <fieldset className="choices" aria-label="Show">
              {(Object.keys(FILTERS) as (keyof typeof FILTERS)[])
                .filter((key) => withAi || key === "all" || key === "you")
                .map((key) => (
                  <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                    {FILTERS[key]}
                  </button>
                ))}
            </fieldset>
            <input
              type="search"
              aria-label="Search requests"
              placeholder="Search requests"
              className="input list-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          {shown.length ? (
            <ul className="card overflow-hidden" aria-label="Requests">
              {shown.map((r) =>
                r.type === "ai" ? (
                  <AiRequestRow key={r.request.id} request={r.request} />
                ) : (
                  <AppRequestRow key={r.request.id} request={r.request} />
                ),
              )}
            </ul>
          ) : (
            <p className="card p-5">
              {wanted
                ? "No requests match that search."
                : filter === "you"
                  ? "Nothing is waiting for you."
                  : filter === "ai"
                    ? "Nobody has asked for an AI tool yet."
                    : "No requests for apps that you can see."}
            </p>
          )}
        </>
      )}
    </>
  );
}

export function NewAiRequest() {
  return (
    <>
      <PageHeader
        back={<Back to="/requests">Requests</Back>}
        title="Ask for an AI tool"
        sub="For a new tool, an AI feature in a system you already have, or an agent."
      />
      <AiRequestForm />
    </>
  );
}

export function EditAiRequest() {
  const { id } = useParams({ from: "/shell/requests/ai/$id/edit" });
  const { data: request } = useSuspenseQuery(queries.aiRequest(id));
  return (
    <>
      <PageHeader
        back={
          <Back to="/requests/ai/$id" params={{ id }}>
            {request.title}
          </Back>
        }
        title="Change the request"
        sub="Saving sends it back to the people who decide. Stages that approved it stay approved."
      />
      <AiRequestForm request={request} />
    </>
  );
}

const NAMES: Record<AiRequestKind, string> = {
  new_tool: "What's the tool called?",
  feature: "What's the feature called?",
  agent: "What's the agent called?",
};

/** Someone else got there first, so what's on screen is out of date. What the person typed stays. */
const readAgain = (error: Error) => {
  if (error instanceof ApiError && error.status === 409) return queryClient.invalidateQueries();
};

function AiRequestForm({ request }: { request?: AiRequestDetail }) {
  const navigate = useNavigate();
  const { system: chosen } = useSearch({ strict: false }) as { system?: string };
  const { data: systems } = useSuspenseQuery(queries.systems);
  const { data: teams } = useSuspenseQuery(queries.teams);
  const [kind, setKind] = useState<AiRequestKind>(request?.kind ?? (chosen ? "feature" : "new_tool"));
  const { data: known } = useSuspenseQuery(queries.starterCatalog);
  const [vendor, setVendor] = useState(request?.vendor ?? "");
  const [answers, setAnswers] = useState<RiskAnswers>(
    request?.answers ?? {
      personalData: false,
      confidentialData: false,
      writeAccess: false,
      autonomous: false,
      customerFacing: false,
      peopleDecisions: false,
      trainsOnData: "unknown",
    },
  );
  const risk = assessRisk(answers);
  const save = useMutation({
    mutationFn: (form: FormData) => {
      const text = (name: string) => textIn(form, name) || null;
      const input: CreateAiRequestInput = {
        kind,
        title: textIn(form, "title"),
        vendor: kind === "new_tool" ? vendor.trim() || null : null,
        systemId: kind === "new_tool" ? null : text("systemId"),
        capability: textIn(form, "capability"),
        businessCase: textIn(form, "businessCase"),
        dataDescription: textIn(form, "dataDescription"),
        teamId: text("teamId"),
        expectedUsers: text("expectedUsers") ? Number(text("expectedUsers")) : null,
        estimatedCost: text("estimatedCost"),
        url: text("url"),
        ...answers,
      };
      return request
        ? api.updateAiRequest(request.id, { ...input, version: request.version })
        : api.createAiRequest(input);
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(queries.aiRequest(saved.id).queryKey, saved);
      await queryClient.invalidateQueries();
      await navigate({ to: "/requests/ai/$id", params: { id: saved.id } });
    },
    onError: readAgain,
  });
  return (
    <form
      className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <section className="card marks-required flex flex-col gap-5 p-5">
          <RequiredNote />
          <SelectField
            label="What are you asking for?"
            value={kind}
            onChange={(e) => setKind(e.target.value as AiRequestKind)}
          >
            {AI_REQUEST_KINDS.map((k) => (
              <option key={k} value={k}>
                {AI_REQUEST_KIND_LABEL[k]}
              </option>
            ))}
          </SelectField>
          <TextField
            label={NAMES[kind]}
            name="title"
            defaultValue={request?.title}
            maxLength={120}
            autoComplete="off"
            required
          />
          {kind === "new_tool" ? (
            <VendorField value={vendor} onChange={setVendor} vendors={known.vendors} canAdd />
          ) : (
            <SelectField
              label="Which system is it in?"
              name="systemId"
              defaultValue={request?.system?.id ?? chosen ?? ""}
              required
              hint="If it isn't here, ask an admin to add the system first."
            >
              <option value="">Choose one</option>
              {systems.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </SelectField>
          )}
          <TextField
            label="What do you want to use it for?"
            name="capability"
            defaultValue={request?.capability}
            maxLength={300}
            autoComplete="off"
            required
            hint="In a sentence. This is what gets approved."
            placeholder="Sum up meeting notes and draft follow-up emails"
          />
          <TextArea
            label="Why do you need it?"
            name="businessCase"
            defaultValue={request?.businessCase}
            maxLength={5000}
            rows={4}
            required
            hint="The problem it solves, and what that's worth. Everyone here can read this."
          />
          <TextArea
            label="What data will it see?"
            name="dataDescription"
            defaultValue={request?.dataDescription}
            maxLength={5000}
            rows={3}
            placeholder="Meeting notes, and no customer records"
          />
          <SelectField label="Which team is it for?" name="teamId" defaultValue={request?.team?.id ?? ""}>
            <option value="">No team</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </SelectField>
          <TextField
            label="How many people will use it?"
            name="expectedUsers"
            type="number"
            inputMode="numeric"
            min={0}
            defaultValue={request?.expectedUsers ?? ""}
          />
          <TextField
            label="What will it cost?"
            name="estimatedCost"
            defaultValue={request?.estimatedCost ?? ""}
            maxLength={200}
            autoComplete="off"
            placeholder="$30 a person each month"
          />
          <TextField
            label="Website"
            name="url"
            type="url"
            inputMode="url"
            defaultValue={request?.url ?? ""}
            maxLength={2000}
            autoComplete="off"
            placeholder="https://"
          />
        </section>
        <fieldset className="card flex flex-col gap-1 p-5">
          <legend className="sr-only">Questions about risk</legend>
          <h2>Questions about risk</h2>
          <p>Tick what's true. Your answers set the risk level, which decides who looks at the request.</p>
          {(Object.entries(RISK_QUESTIONS) as [RiskQuestion, string][]).map(([key, question]) => (
            <label key={key} className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
              <input
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-(--primary)"
                checked={answers[key]}
                onChange={(e) => setAnswers({ ...answers, [key]: e.target.checked })}
              />
              {question}
            </label>
          ))}
          <SelectField
            label={TRAINING_QUESTION}
            value={answers.trainsOnData}
            onChange={(e) => setAnswers({ ...answers, trainsOnData: e.target.value as TrainingAnswer })}
          >
            {TRAINING_ANSWERS.map((a) => (
              <option key={a} value={a}>
                {TRAINING_ANSWER_LABEL[a]}
              </option>
            ))}
          </SelectField>
        </fieldset>
        {save.error && <Alert>{save.error.message}</Alert>}
        <div className="flex flex-wrap gap-2 max-lg:order-last">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            Send request
          </button>
          {request ? (
            <Link to="/requests/ai/$id" params={{ id: request.id }} className="btn">
              Cancel
            </Link>
          ) : (
            <Link to="/requests" className="btn">
              Cancel
            </Link>
          )}
        </div>
      </div>
      <aside className="flex min-w-0 flex-col gap-4">
        <section className="card flex flex-col gap-2 p-5" aria-live="polite">
          <h2>Risk level</h2>
          <Risk level={risk.level} />
          <Reasons reasons={risk.reasons} />
        </section>
        <section className="card flex flex-col gap-2 p-5">
          <h2>What happens next</h2>
          <ol className="flex list-decimal flex-col gap-2 pl-5">
            <li>It goes through your AI council, one stage at a time. Without a council, an admin decides.</li>
            <li>They approve it, ask you to change something or say no.</li>
            <li>Once it's approved, it's on the list of AI tools, with any conditions they set.</li>
          </ol>
        </section>
      </aside>
    </form>
  );
}

const Reasons = ({ reasons }: { reasons: string[] }) => (
  <ul className="flex list-disc flex-col gap-1 pl-5">
    {reasons.map((r) => (
      <li key={r}>{r}</li>
    ))}
  </ul>
);

/** Saves a change to one request, and shows how it is now. */
function useStep<T>(change: (input: T) => Promise<AiRequestDetail>, done?: () => void) {
  return useMutation({
    mutationFn: change,
    onSuccess: async (saved) => {
      done?.();
      queryClient.setQueryData(queries.aiRequest(saved.id).queryKey, saved);
      await queryClient.invalidateQueries();
    },
    onError: readAgain,
  });
}

export function AiRequestPage() {
  const { id } = useParams({ from: "/shell/requests/ai/$id" });
  const { data: request } = useSuspenseQuery(queries.aiRequest(id));
  const { answers } = request;
  const yes = (Object.entries(RISK_QUESTIONS) as [RiskQuestion, string][]).filter(([key]) => answers[key]);
  return (
    <>
      <PageHeader
        back={<Back to="/requests">Requests</Back>}
        title={request.title}
        sub={`${request.isYours ? "You" : request.requestedBy} asked for this AI tool on ${formatMoment(request.createdAt)}.`}
      >
        {request.canEdit && (
          <Link to="/requests/ai/$id/edit" params={{ id }} className="btn btn-primary">
            Change and send again
          </Link>
        )}
      </PageHeader>
      <Outcome request={request} />
      {request.isYours && request.canDecide && (
        <section className="card flex flex-col gap-1 p-5">
          <h2>This is your own request</h2>
          <p>Nobody else can decide on it, so you can. The record will say that you did.</p>
        </section>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3.5 p-5">
            <h2>The request</h2>
            <dl className="facts">
              <dt>What it's for</dt>
              <dd className="[overflow-wrap:anywhere]">{request.capability}</dd>
              <dt>Why</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{request.businessCase}</dd>
              <dt>Kind</dt>
              <dd>{AI_REQUEST_KIND_LABEL[request.kind]}</dd>
              {request.kind !== "new_tool" && (
                <>
                  <dt>System</dt>
                  <dd className="[overflow-wrap:anywhere]">
                    {request.system ? (
                      <Link to="/systems/$id" params={{ id: request.system.id }}>
                        {request.system.name}
                      </Link>
                    ) : (
                      "Not listed anymore"
                    )}
                  </dd>
                </>
              )}
              {request.vendor && (
                <>
                  <dt>Vendor</dt>
                  <dd className="[overflow-wrap:anywhere]">{request.vendor}</dd>
                </>
              )}
              <dt>Data</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{request.dataDescription || "Not said"}</dd>
              <dt>Team</dt>
              <dd className="[overflow-wrap:anywhere]">{request.team?.name ?? "Not set"}</dd>
              <dt>People</dt>
              <dd>{request.expectedUsers ?? "Not said"}</dd>
              <dt>Cost</dt>
              <dd className="[overflow-wrap:anywhere]">{request.estimatedCost ?? "Not said"}</dd>
              <dt>Website</dt>
              <dd className="[overflow-wrap:anywhere]">{request.url ? <Out href={request.url} /> : "Not set"}</dd>
            </dl>
          </section>
          {request.canDecide && <Decide key={request.version} request={request} />}
          <Discussion request={request} />
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <Card title="Risk level">
            <Risk level={request.riskLevel} />
            <Reasons reasons={request.reasons} />
            <details className="w-full">
              <summary className="min-h-11 cursor-pointer py-2">Answers</summary>
              <ul className="flex list-disc flex-col gap-1 pt-2 pl-5">
                {yes.map(([key, question]) => (
                  <li key={key}>{question} Yes.</li>
                ))}
                {yes.length === 0 && <li>None of the questions about risk were ticked.</li>}
                <li>
                  {TRAINING_QUESTION} {TRAINING_ANSWER_LABEL[answers.trainsOnData]}.
                </li>
              </ul>
            </details>
          </Card>
          <Stages request={request} />
          {request.canWithdraw && <Withdraw request={request} />}
        </aside>
      </div>
    </>
  );
}

function Outcome({ request }: { request: AiRequestDetail }) {
  const last = (type: AiEventType) => request.events.findLast((e) => e.type === type);
  const who = request.isYours ? "You" : request.requestedBy;
  let text: ReactNode;
  let quote = "";
  switch (request.status) {
    case "in_review":
      text = request.canDecide
        ? `It's in ${request.stage}. Approve it, ask for changes or reject it below.`
        : request.youApproved
          ? `You approved it. ${request.stage} needs everyone, so it's waiting for the others.`
          : `It's in ${request.stage} now.`;
      break;
    case "changes_requested": {
      const asked = last("changes_requested");
      text = `${asked?.by} asked for changes. ${request.isYours ? "Change it and send it again." : `It's waiting for ${request.requestedBy}.`}`;
      quote = asked?.comment ?? "";
      break;
    }
    case "approved": {
      text = (
        <>
          {request.conditions ? "It's approved, with conditions." : "It's approved."}
          {request.result && (
            <>
              {" "}
              It's on the list of AI tools as{" "}
              <Link to="/systems/$id" params={{ id: request.result.id }} className="underline">
                {request.result.name}
              </Link>
              .
            </>
          )}
        </>
      );
      break;
    }
    case "rejected": {
      const no = last("rejected");
      text = `${no?.by} rejected it.`;
      quote = no?.comment ?? "";
      break;
    }
    case "withdrawn": {
      const by = last("withdrawn")?.by;
      text = `${by === request.requestedBy ? who : by} withdrew it.`;
    }
  }
  return (
    <section className="card flex flex-col items-start gap-3 p-5" aria-label="Where it stands">
      <AiRequestStatusPill request={request} />
      <p className="[overflow-wrap:anywhere]">{text}</p>
      {quote && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{quote}”</p>}
      {request.status === "approved" && request.conditions && (
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          <strong className="font-semibold">Conditions:</strong> {request.conditions}
        </p>
      )}
    </section>
  );
}

const STEP_ICON: Record<AiRequestDetail["steps"][number]["status"], [IconName, tone: string]> = {
  waiting: ["none", "muted"],
  active: ["wait", ""],
  approved: ["ok", "text-(--ok)"],
  rejected: ["block", "muted"],
};

function Stages({ request }: { request: AiRequestDetail }) {
  return (
    <Card title="Stages">
      <ol className="flex w-full flex-col gap-3" aria-label="Stages">
        {request.steps.map((s) => {
          const [icon, tone] = STEP_ICON[s.status];
          return (
            <li key={s.id} className="flex items-start gap-3">
              <span className={`pt-0.5 ${tone}`}>
                <Icon name={icon} size={20} />
              </span>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <div className="font-semibold">{s.name}</div>
                <div>{AI_STEP_STATUS_LABEL[s.status]}</div>
                {s.approvedBy.length > 0 && <div className="small muted">Approved by {s.approvedBy.join(", ")}</div>}
                {s.reviewers.length > 0 && (
                  <div className="small muted">
                    {s.reviewers.join(", ")}
                    {s.reviewers.length > 1 && `. ${STAGE_RULE_LABEL[s.rule]}.`}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

const CHOICES = { approve: "Approve", request_changes: "Ask for changes", reject: "Reject" } as const;
type Choice = keyof typeof CHOICES;

function Decide({ request }: { request: AiRequestDetail }) {
  const [choice, setChoice] = useState<Choice>("approve");
  const send = useStep((input: DecideAiRequestInput) => api.decideAiRequest(request.id, input));
  const who = request.isYours ? "you" : request.requestedBy;
  const field = {
    approve: { label: "Comment", hint: "Optional. Everyone here can read this.", button: "Approve request" },
    request_changes: { label: "What needs to change?", hint: `This goes back to ${who}.`, button: "Send it back" },
    reject: {
      label: "Why not?",
      hint: "Say what to do instead. Everyone here can read this.",
      button: "Reject request",
    },
  }[choice];
  return (
    <form
      className="card marks-required flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const base = { version: request.version, comment: textIn(form, "comment") };
        send.mutate(
          choice === "approve"
            ? { ...base, decision: choice, conditions: textIn(form, "conditions") }
            : { ...base, decision: choice },
        );
      }}
    >
      <h2>Your decision for {request.stage}</h2>
      <fieldset className="choices self-start" aria-label="Decision">
        {(Object.keys(CHOICES) as Choice[]).map((key) => (
          <button key={key} type="button" aria-pressed={choice === key} onClick={() => setChoice(key)}>
            {CHOICES[key]}
          </button>
        ))}
      </fieldset>
      {choice === "approve" && (
        <TextArea
          label="Conditions"
          name="conditions"
          rows={2}
          maxLength={5000}
          hint="Optional. What people have to keep to. They're listed with the tool."
          placeholder="No customer data"
        />
      )}
      <TextArea
        key={choice}
        label={field.label}
        hint={field.hint}
        name="comment"
        rows={3}
        maxLength={5000}
        required={choice !== "approve"}
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      <button key={`${choice}-send`} type="submit" className="btn btn-primary self-start" disabled={send.isPending}>
        {field.button}
      </button>
    </form>
  );
}

const HAPPENED: Record<AiEventType, string> = {
  submitted: "asked for this",
  resubmitted: "changed the request and sent it again",
  comment: "commented",
  approved: "approved it",
  changes_requested: "asked for changes",
  rejected: "rejected it",
  withdrawn: "withdrew it",
};

/** What happened, oldest first, so it reads as a conversation. */
function Discussion({ request }: { request: AiRequestDetail }) {
  return (
    <section className="card flex flex-col gap-3 p-5">
      <h2>Discussion</h2>
      <ol className="flex flex-col gap-3" aria-label="Discussion">
        {request.events.map((e) => (
          <li key={e.id} className="flex flex-col gap-0.5 border-t border-(--line) pt-3 first:border-0 first:pt-0">
            <p className="[overflow-wrap:anywhere]">
              <strong className="font-semibold">{e.by}</strong> {HAPPENED[e.type]}
              {e.stage && e.type !== "comment" && `, in ${e.stage}`}
            </p>
            {e.own && (
              <span className="pill pill-muted self-start">
                <Icon name="members" size={14} />
                Decided on their own request
              </span>
            )}
            {e.comment && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{e.comment}”</p>}
            {e.conditions && (
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                <strong className="font-semibold">Conditions:</strong> {e.conditions}
              </p>
            )}
            <time className="small muted" dateTime={e.at}>
              {formatMoment(e.at)}
            </time>
          </li>
        ))}
      </ol>
      <Comment id={request.id} />
    </section>
  );
}

function Comment({ id }: { id: string }) {
  const [text, setText] = useState("");
  const send = useStep(
    (comment: string) => api.commentOnAiRequest(id, comment),
    () => setText(""),
  );
  return (
    <form
      className="flex flex-col gap-3 border-t border-(--line) pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(text.trim());
      }}
    >
      <TextArea
        label="Add a comment"
        rows={2}
        maxLength={5000}
        value={text}
        onChange={(e) => setText(e.target.value)}
        hint="Ask a question or add something useful. Everyone here can read this."
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      <button type="submit" className="btn self-start" disabled={send.isPending || !text.trim()}>
        Comment
      </button>
    </form>
  );
}

function Withdraw({ request }: { request: AiRequestDetail }) {
  const run: UseMutationResult<AiRequestDetail, Error, FormData> = useStep(() =>
    api.withdrawAiRequest(request.id, request.version),
  );
  return (
    <Card title="Withdraw the request">
      <p>Nobody has to decide on it then. It stays on the list as withdrawn, and can't be opened again.</p>
      <Behind label="Withdraw">
        {(close) => (
          <SmallForm save={run} action="Withdraw it" onCancel={close} onSubmit={run.mutate}>
            {null}
          </SmallForm>
        )}
      </Behind>
    </Card>
  );
}
