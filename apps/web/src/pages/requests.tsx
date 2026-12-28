import {
  type AppRequest,
  type AppRequestDetail,
  type AppRequestEvent,
  type AppRequestInput,
  type DecideRequestInput,
  likelyTier,
  RISK_TIERS,
  type RiskTier,
  systemKey,
} from "@palouse/schemas";
import { Alert, Icon, type IconName, RequiredNote, SelectField, TextArea, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useState } from "react";
import { ApiError, api, modulesOn, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, formatMoment, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { rowsFrom, SystemsField, systemsIn } from "./app-form.tsx";
import { CopyPolicies } from "./standards.tsx";

const refresh = () =>
  Promise.all(["requests", "notifications"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));

/** Someone else got there first, so what's on screen is out of date. What the person typed stays. */
const readAgain = (error: Error) => {
  if (error instanceof ApiError && error.status === 409) return refresh();
};

/** What the status means for whoever is looking. */
function statusOf(r: AppRequest): [tone: string, icon: IconName, label: string] {
  if (r.app) return ["ok", "ok", "App added"];
  switch (r.status) {
    case "waiting":
      return ["medium", "wait", "Needs a decision"];
    case "asked":
      return ["medium", "wait", r.isYours ? "Needs your answer" : `Waiting for ${r.requestedBy}`];
    case "accepted":
      return ["ok", "ok", "Accepted"];
    case "declined":
      return ["muted", "block", "Declined"];
  }
}
export function RequestStatus({ request }: { request: AppRequest }) {
  const [tone, icon, label] = statusOf(request);
  return (
    <span className={`pill pill-${tone} whitespace-normal`}>
      <Icon name={icon} size={14} />
      {label}
    </span>
  );
}

/** Where a page about a request goes back to. Requests for apps are on the Apps page without AI governance. */
const BackToRequests = () => (modulesOn("ai") ? <Back to="/requests">Requests</Back> : <Back to="/apps">Apps</Back>);

export function RequestList({ requests }: { requests: AppRequest[] }) {
  return (
    <ul className="card overflow-hidden" aria-label="Requests">
      {requests.map((r) => (
        <li key={r.id} className="border-b border-(--line) last:border-0">
          <Link to="/apps/requests/$id" params={{ id: r.id }} className="finding-row flex-wrap">
            <span className="flex min-w-0 flex-[1_1_220px] flex-col">
              <span className="font-semibold [overflow-wrap:anywhere]">{r.name}</span>
              <span className="small muted [overflow-wrap:anywhere]">
                Asked for by {r.isYours ? "you" : r.requestedBy}
              </span>
            </span>
            <RequestStatus request={r} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function NewRequest() {
  return (
    <>
      <PageHeader
        back={<BackToRequests />}
        title="Ask for a new app"
        sub="Takes about two minutes. Personal tools with no company data don't need a request."
      />
      <RequestForm />
    </>
  );
}

export function EditRequest() {
  const { id } = useParams({ from: "/shell/apps/requests/$id/edit" });
  const { data: request } = useSuspenseQuery(queries.request(id));
  return (
    <>
      <PageHeader
        back={<BackToRequests />}
        title={`Change your request for ${request.name}`}
        sub="Saving sends it to the reviewers again."
      />
      <RequestForm request={request} />
    </>
  );
}

const TIER_REASON: Record<RiskTier, string> = {
  personal: "It has no company data. You can start without a request.",
  team: "It uses company data.",
  "business-critical": "It uses regulated data.",
};

function RequestForm({ request }: { request?: AppRequestDetail }) {
  const navigate = useNavigate();
  const { data: people } = useSuspenseQuery(queries.people);
  const [systems, setSystems] = useState(() => rowsFrom(request?.systems ?? []));
  const tier = likelyTier(systemsIn(systems));
  const save = useMutation({
    mutationFn: (form: FormData) => {
      const text = (name: string) => String(form.get(name) ?? "").trim();
      const input: AppRequestInput = {
        name: text("name"),
        purpose: text("purpose"),
        audience: text("audience"),
        ownerId: text("ownerId") || null,
        systems: systemsIn(systems),
        ticketUrl: text("ticketUrl") || null,
      };
      return request ? api.updateRequest(request.id, { ...input, version: request.version }) : api.createRequest(input);
    },
    onSuccess: async (saved) => {
      queryClient.setQueryData(queries.request(saved.id).queryKey, saved);
      await refresh();
      await navigate({ to: "/apps/requests/$id", params: { id: saved.id } });
    },
    onError: readAgain,
  });
  const error = save.error;
  const errorFor = (field: string) => (error instanceof ApiError && error.field === field ? error.message : undefined);
  const shown = ["name", "purpose", "audience", "ticketUrl"].some(errorFor);
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <form
        className="card marks-required flex flex-col gap-5 p-5"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          save.mutate(new FormData(e.currentTarget));
        }}
      >
        <RequiredNote />
        <TextField
          label="What should we call it?"
          name="name"
          defaultValue={request?.name}
          maxLength={120}
          required
          error={errorFor("name")}
        />
        <TextArea
          label="What is it for?"
          name="purpose"
          defaultValue={request?.purpose}
          maxLength={500}
          rows={3}
          required
          hint="Say who has the problem today and what it costs them."
          error={errorFor("purpose")}
        />
        <TextField
          label="Who will use it?"
          name="audience"
          defaultValue={request?.audience}
          maxLength={200}
          required
          placeholder="About 40 yard staff and drivers"
          error={errorFor("audience")}
        />
        <SelectField
          label="Who will own it?"
          name="ownerId"
          defaultValue={request?.owner?.id ?? ""}
          hint="The owner answers for the app once people use it."
        >
          <option value="">Not decided yet</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
        <SystemsField
          legend="What data does it need?"
          hint="The systems it would connect to, and how sensitive the data is. Leave this empty if it needs none."
          systems={systems}
          onChange={setSystems}
        />
        <TextField
          label="Link to a ticket"
          name="ticketUrl"
          type="url"
          inputMode="url"
          placeholder="https://"
          defaultValue={request?.ticketUrl ?? ""}
          hint="Paste it if your team tracks requests somewhere else."
          error={errorFor("ticketUrl")}
        />
        {error && !shown && <Alert>{error.message}</Alert>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            Send request
          </button>
          {request ? (
            <Link to="/apps/requests/$id" params={{ id: request.id }} className="btn">
              Cancel
            </Link>
          ) : (
            <Link to={modulesOn("ai") ? "/requests" : "/apps"} className="btn">
              Cancel
            </Link>
          )}
        </div>
      </form>
      <aside className="flex flex-col gap-4">
        <section className="card flex flex-col gap-2 p-5" aria-live="polite">
          <h2>Likely risk tier</h2>
          <p className="font-semibold">{TIER_LABEL[tier]}</p>
          <p>{TIER_REASON[tier]} A reviewer decides.</p>
        </section>
        <section className="card flex flex-col gap-2 p-5">
          <h2>What happens next</h2>
          <ol className="flex list-decimal flex-col gap-2 pl-5">
            <li>A reviewer accepts it, asks a question or says no.</li>
            <li>You get your organization's policies, ready to give to your coding agent.</li>
            <li>When you add the app, it's linked to this request.</li>
          </ol>
        </section>
      </aside>
    </div>
  );
}

export function RequestDetail() {
  const { id } = useParams({ from: "/shell/apps/requests/$id" });
  const { data: request } = useSuspenseQuery(queries.request(id));
  const { org } = useMe();
  const [again, setAgain] = useState(false);
  const mayDecide = org.role !== "member" && !request.app;
  const open = request.status === "waiting" || request.status === "asked";
  const deciding = mayDecide && (open || again);
  return (
    <>
      <PageHeader
        back={<BackToRequests />}
        title={request.name}
        sub={`${request.isYours ? "You" : request.requestedBy} asked for this app on ${formatMoment(request.createdAt)}.`}
      >
        {request.isYours && request.status !== "accepted" && (
          <Link to="/apps/requests/$id/edit" params={{ id }} className="btn">
            {request.status === "declined" ? "Change and send again" : "Change the request"}
          </Link>
        )}
        {mayDecide && !open && !again && (
          <button type="button" className="btn" onClick={() => setAgain(true)}>
            Change the decision
          </button>
        )}
      </PageHeader>
      <Outcome request={request} />
      {request.isYours && deciding && (
        <section className="card flex flex-col gap-1 p-5">
          <h2>This is your own request</h2>
          <p>You can still decide on it. The record will say that you did.</p>
        </section>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3.5 p-5">
            <h2>The request</h2>
            <dl className="facts">
              <dt>What it's for</dt>
              <dd className="whitespace-pre-wrap">{request.purpose}</dd>
              <dt>Who uses it</dt>
              <dd>{request.audience}</dd>
              <dt>Owner</dt>
              <dd>{request.owner?.name ?? "Not decided yet"}</dd>
              <dt>Data</dt>
              <dd>
                {request.systems.length === 0 && "No company data"}
                {request.systems.map((s) => (
                  <div key={s.name}>
                    {s.name}, {CLASS_LABEL[s.classification].toLowerCase()}
                  </div>
                ))}
              </dd>
              <dt>Ticket</dt>
              <dd>
                {request.ticketUrl ? (
                  <a href={request.ticketUrl} target="_blank" rel="noreferrer">
                    {request.ticketUrl}
                  </a>
                ) : (
                  "None linked"
                )}
              </dd>
            </dl>
          </section>
          {request.isYours && request.status === "asked" && <Answer request={request} />}
          {deciding && <Decide request={request} onDone={() => setAgain(false)} />}
          <History events={request.events} />
        </div>
        <aside className="flex flex-col gap-4">
          {deciding && <Before request={request} />}
          <section className="card flex flex-col gap-2 p-5">
            <h2>What accepting does</h2>
            <p>It says the idea is fine to build. It doesn't approve any release.</p>
          </section>
        </aside>
      </div>
    </>
  );
}

function Outcome({ request }: { request: AppRequestDetail }) {
  const last = (type: AppRequestEvent["type"]) => request.events.findLast((e) => e.type === type);
  const said = request.status === "waiting" ? undefined : last(request.status);
  let text: ReactNode = "The reviewers and admins were told. You can start building in the meantime with made-up data.";
  if (!request.isYours) text = "Accept it, ask a question or decline it below.";
  if (request.status === "asked" && said) {
    text = request.isYours ? `${said.by} asked you a question.` : `${said.by} asked a question.`;
  }
  if (request.status === "accepted" && said) {
    text = `${said.by} accepted this as ${request.riskTier ? TIER_LABEL[request.riskTier].toLowerCase() : "an app"}. Releases still have to pass a review.`;
  }
  if (request.status === "declined" && said) {
    text = `${said.by} declined this.${request.isYours ? " You can change it and send it again." : ""}`;
  }
  return (
    <section className="card flex flex-col gap-3 p-5">
      <div>
        <RequestStatus request={request} />
      </div>
      <p>{text}</p>
      {said?.note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{said.note}”</p>}
      {request.app ? (
        <p>
          It became{" "}
          <Link to="/apps/$id" params={{ id: request.app.id }} className="underline">
            {request.app.name}
          </Link>
          .
        </p>
      ) : (
        request.status === "accepted" && (
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/apps/new" search={{ request: request.id } as never} className="btn btn-primary">
              Add the app
            </Link>
            <CopyPolicies />
          </div>
        )
      )}
    </section>
  );
}

function Answer({ request }: { request: AppRequestDetail }) {
  const send = useMutation({
    mutationFn: (note: string) => api.answerRequest(request.id, { version: request.version, note }),
    onSuccess: async (saved) => {
      queryClient.setQueryData(queries.request(saved.id).queryKey, saved);
      await refresh();
    },
    onError: readAgain,
  });
  return (
    <form
      className="card flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(String(new FormData(e.currentTarget).get("note")));
      }}
    >
      <h2>Your answer</h2>
      <TextArea label="Answer" name="note" rows={3} maxLength={1_000} required />
      {send.error && <Alert>{send.error.message}</Alert>}
      <button type="submit" className="btn btn-primary self-start" disabled={send.isPending}>
        Send answer
      </button>
    </form>
  );
}

const CHOICES = { accept: "Accept", ask: "Ask a question", decline: "Decline" } as const;
type Choice = keyof typeof CHOICES;

function Decide({ request, onDone }: { request: AppRequestDetail; onDone: () => void }) {
  const [choice, setChoice] = useState<Choice>("accept");
  const suggested = likelyTier(request.systems);
  const send = useMutation({
    mutationFn: (input: DecideRequestInput) => api.decideRequest(request.id, input),
    onSuccess: async (saved) => {
      onDone();
      queryClient.setQueryData(queries.request(saved.id).queryKey, saved);
      await refresh();
    },
    onError: readAgain,
  });
  const who = request.isYours ? "you" : request.requestedBy;
  const field = {
    accept: {
      label: request.isYours ? "Note" : `Note for ${who}`,
      hint: "Optional. Say what to watch out for.",
      button: "Accept request",
    },
    ask: { label: "What do you need to know?", hint: `${who} can answer in Palouse.`, button: "Send question" },
    decline: {
      label: "Why not?",
      hint: request.isYours ? "This is kept with the request." : `${who} will read this. Suggest what to do instead.`,
      button: "Decline request",
    },
  }[choice];
  return (
    <form
      className="card flex flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const base = { version: request.version, note: String(form.get("note") ?? "") };
        send.mutate(
          choice === "accept"
            ? { ...base, decision: choice, riskTier: String(form.get("riskTier")) as RiskTier }
            : { ...base, decision: choice },
        );
      }}
    >
      <h2>Your decision</h2>
      <fieldset className="choices self-start" aria-label="Decision">
        {(Object.keys(CHOICES) as Choice[])
          .filter((key) => key !== "ask" || !request.isYours)
          .map((key) => (
            <button key={key} type="button" aria-pressed={choice === key} onClick={() => setChoice(key)}>
              {CHOICES[key]}
            </button>
          ))}
      </fieldset>
      {choice === "accept" && (
        <SelectField
          label="Risk tier"
          name="riskTier"
          defaultValue={request.riskTier ?? suggested}
          hint={`We suggest ${TIER_LABEL[suggested]}. ${TIER_REASON[suggested].split(". ")[0]?.replace(/\.$/, "")}.`}
        >
          {RISK_TIERS.map((t) => (
            <option key={t} value={t}>
              {TIER_LABEL[t]}
            </option>
          ))}
        </SelectField>
      )}
      <TextArea
        key={choice}
        label={field.label}
        hint={field.hint}
        name="note"
        rows={3}
        maxLength={1_000}
        required={choice !== "accept"}
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      <button type="submit" className="btn btn-primary self-start" disabled={send.isPending}>
        {field.button}
      </button>
    </form>
  );
}

/** What's worth knowing first. It only uses what everyone in the organization can already see. */
function Before({ request }: { request: AppRequestDetail }) {
  const { data: apps } = useQuery(queries.apps);
  if (!apps) return null;
  const inUse = apps.filter((a) => a.status !== "retired");
  const keys = new Set(request.systems.map((s) => systemKey(s.name)));
  const same = inUse.filter((a) => a.systems.some((s) => keys.has(systemKey(s.name))));
  const owned = request.owner ? inUse.filter((a) => a.owner?.id === request.owner?.id) : [];
  const links = (list: typeof apps) =>
    list.slice(0, 5).map((a) => (
      <li key={a.id}>
        <Link to="/apps/$id" params={{ id: a.id }} className="underline [overflow-wrap:anywhere]">
          {a.name}
        </Link>
        {a.description && <div className="small muted [overflow-wrap:anywhere]">{a.description}</div>}
      </li>
    ));
  return (
    <section className="card flex flex-col gap-3 p-5">
      <h2>Before you decide</h2>
      <p>{same.length ? `${plural(same.length, "app")} in use with the same data:` : "No other app uses this data."}</p>
      {same.length > 0 && <ul className="flex flex-col gap-2">{links(same)}</ul>}
      {request.owner && (
        <p>
          {request.owner.name} owns {owned.length ? plural(owned.length, "app") : "no apps yet"}
          {owned.length ? ":" : "."}
        </p>
      )}
      {owned.length > 0 && <ul className="flex flex-col gap-2">{links(owned)}</ul>}
    </section>
  );
}

const HAPPENED: Record<AppRequestEvent["type"], string> = {
  requested: "asked for this app",
  changed: "changed the request and sent it",
  asked: "asked a question",
  answered: "answered",
  accepted: "accepted it",
  declined: "declined it",
  added: "added the app",
};

function History({ events }: { events: AppRequestEvent[] }) {
  return (
    <section className="card flex flex-col gap-3 p-5">
      <h2>History</h2>
      <ol className="flex flex-col gap-3" aria-label="History">
        {events.toReversed().map((e) => (
          <li key={e.id} className="flex flex-col gap-0.5 border-t border-(--line) pt-3 first:border-0 first:pt-0">
            <p className="[overflow-wrap:anywhere]">
              <strong className="font-semibold">{e.by}</strong> {HAPPENED[e.type]}
              {e.riskTier && `, as ${TIER_LABEL[e.riskTier].toLowerCase()}`}
            </p>
            {e.own && (
              <span className="pill pill-muted self-start">
                <Icon name="members" size={14} />
                Decided on their own request
              </span>
            )}
            {e.note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{e.note}”</p>}
            <time className="small muted" dateTime={e.at}>
              {formatMoment(e.at)}
            </time>
          </li>
        ))}
      </ol>
    </section>
  );
}
