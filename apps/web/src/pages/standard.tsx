import {
  BUILDER_TOOLS,
  CHECK_LABEL,
  type ChecksPreview,
  checkText,
  isPackageCheck,
  type ProposalState,
  previewChecksInput,
  type Standard,
  type StandardContent,
  type StandardPage,
  type StandardProposal,
  type StandardProposalDetail,
  type StandardResult,
  standardChanges,
  standardContent,
  standardText,
} from "@palouse/schemas";
import { Alert, Icon, type IconName, Loading, TextArea, TextField } from "@palouse/ui";
import { keepPreviousData, useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, formatMoment, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { lineDiff } from "../line-diff.ts";

type Names = Record<string, string>;
type Field = keyof StandardContent;
export const refreshStandards = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: queries.standards.queryKey }),
    queryClient.invalidateQueries({ queryKey: queries.proposals.queryKey }),
  ]);
/** What it says, without what Palouse adds around it. */
export const contentOf = (s: StandardContent): StandardContent =>
  Object.fromEntries(Object.keys(standardContent.shape).map((k) => [k, s[k as Field]])) as StandardContent;

export const SEVERITY = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };

const FIELD: Record<Field, string> = {
  title: "Title",
  topic: "Topic",
  guidance: "Guidance",
  use: "What to use",
  avoid: "What to avoid",
  required: "Required",
  owner: "Owner",
  appliesTo: "Who it's for",
  checks: "What Palouse checks",
};
/** "Guidance and owner" */
export const fieldNames = (fields: Field[]) =>
  new Intl.ListFormat("en").format(fields.map((f, i) => (i ? FIELD[f].toLowerCase() : FIELD[f])));

const scopeOf = ({ appliesTo: to }: StandardContent, names: Names): [label: string, value: string][] =>
  (
    [
      ["Risk tiers", to.riskTiers.map((t) => TIER_LABEL[t])],
      ["Teams", to.teamIds.map((id) => names[id] ?? "A team that was deleted")],
      ["Built with", to.builderTools.map((t) => BUILDER_TOOLS[t])],
      ["Data", to.data.map((d) => CLASS_LABEL[d])],
      ["Systems", to.systemIds.map((id) => names[id] ?? "A system that was deleted")],
    ] as [string, string[]][]
  ).flatMap(([label, list]) => (list.length ? [[label, list.join(", ")]] : []));
const ownerOf = ({ owner }: StandardContent, names: Names) =>
  owner ? (names[owner.id] ?? "One that was deleted") : "Nobody";

function asText(field: Field, c: StandardContent, names: Names): string {
  switch (field) {
    case "use":
    case "avoid":
      return c[field]
        .map((x) => `${x.name}${x.package ? ` (${x.package})` : ""}${x.note ? `: ${x.note}` : ""}`)
        .join("\n");
    case "required":
      return c.required ? "Yes" : "No";
    case "owner":
      return ownerOf(c, names);
    case "appliesTo":
      return (
        scopeOf(c, names)
          .map(([label, value]) => `${label}: ${value}`)
          .join("\n") || "Every app"
      );
    case "checks":
      return c.checks.map((x) => `${checkText(x)} (${SEVERITY[x.severity]})`).join("\n");
    default:
      return c[field];
  }
}

/** What's different between two versions, part by part. */
function Changes({
  from,
  to,
  names,
  title,
}: {
  from: StandardContent;
  to: StandardContent;
  names: Names;
  title: string;
}) {
  const fields = standardChanges(from, to);
  return (
    <section className="card flex flex-col gap-4 p-5" aria-label={title}>
      <h2>{title}</h2>
      {!fields.length && <p>Nothing. It says the same.</p>}
      {fields.map((f) => (
        <div key={f} className="flex flex-col gap-1">
          <h3 className="font-semibold">{FIELD[f]}</h3>
          <div className="overflow-hidden rounded-(--radius-control) border border-(--line)">
            {lineDiff(asText(f, from, names), asText(f, to, names)).map(
              (l, i) =>
                (l.text || l.kind === "same") && (
                  <p
                    // biome-ignore lint/suspicious/noArrayIndexKey: lines have nothing else that sets them apart
                    key={i}
                    className={`min-h-5 px-3 py-0.5 whitespace-pre-wrap [overflow-wrap:anywhere] ${l.kind === "added" ? "bg-(--okSoft) text-(--ok)" : l.kind === "removed" ? "bg-(--criticalSoft) text-(--critical)" : ""}`}
                  >
                    {l.kind !== "same" && (
                      <span className="sr-only">{l.kind === "added" ? "Added: " : "Removed: "}</span>
                    )}
                    {l.kind !== "same" && <span aria-hidden="true">{l.kind === "added" ? "+ " : "- "}</span>}
                    {l.text}
                  </p>
                ),
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

function Choices({ content: c }: { content: StandardContent }) {
  if (!c.use.length && !c.avoid.length) return null;
  const row = (x: StandardContent["use"][number], kind: "Use" | "Avoid") => (
    <li key={`${kind} ${x.name} ${x.package}`} className="flex items-start gap-2.5">
      <span className={kind === "Use" ? "pt-0.5 text-(--ok)" : "pt-0.5 text-(--critical)"}>
        <Icon name={kind === "Use" ? "ok" : "block"} size={18} />
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <strong className="font-semibold">{kind}</strong> {x.name}
        {x.package && <code className="small block font-(family-name:--font-mono)">{x.package}</code>}
        {x.note && <span className="small muted block">{x.note}</span>}
      </span>
    </li>
  );
  return (
    <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-2" aria-label="What to use and avoid">
      {c.use.map((x) => row(x, "Use"))}
      {c.avoid.map((x) => row(x, "Avoid"))}
    </ul>
  );
}

function Body({ content: c, names }: { content: StandardContent; names: Names }) {
  const scope = scopeOf(c, names);
  return (
    <>
      <section className="card flex flex-col gap-4 p-5" aria-label="What it says">
        <p className="max-w-[72ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{c.guidance}</p>
        <Choices content={c} />
      </section>
      <section className="card flex flex-col gap-3 p-5">
        <h2>Who it's for</h2>
        <dl className="facts">
          {scope.length ? (
            scope.map(([label, value]) => (
              <div key={label} className="contents">
                <dt>{label}</dt>
                <dd className="[overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))
          ) : (
            <>
              <dt>Apps</dt>
              <dd>Every app</dd>
            </>
          )}
          <dt>Required</dt>
          <dd>{c.required ? "Yes. Coding agents always get it in full" : "No"}</dd>
          <dt>Owner</dt>
          <dd className="[overflow-wrap:anywhere]">{ownerOf(c, names)}</dd>
          <dt>Topic</dt>
          <dd className="[overflow-wrap:anywhere]">{c.topic || "None"}</dd>
          {!c.checks.length && (
            <>
              <dt>Checked</dt>
              <dd>No. It's guidance, so Palouse doesn't look for it in code</dd>
            </>
          )}
        </dl>
      </section>
      {c.checks.length > 0 && (
        <section className="card flex flex-col gap-3 p-5">
          <h2>What Palouse checks</h2>
          <p className="max-w-[70ch]">
            Every scan looks for this in the apps that the policy is for. The release rules decide whether breaking it
            blocks an app.
          </p>
          <dl className="facts">
            {c.checks.map((x) => (
              <div key={checkText(x)} className="contents">
                <dt>{CHECK_LABEL[x.kind]}</dt>
                <dd className="[overflow-wrap:anywhere]">
                  <code className="font-(family-name:--font-mono) text-[13px]">{x.names.join(", ")}</code>
                  <span className="small muted block">Severity: {SEVERITY[x.severity].toLowerCase()}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </>
  );
}

const by = (v: { publishedBy: string | null; publishedAt: string }) =>
  `Published${v.publishedBy ? ` by ${v.publishedBy}` : ""} on ${formatMoment(v.publishedAt)}.`;

export function StandardDetail() {
  const { id } = useParams({ from: "/shell/policies/$id" });
  const { org } = useMe();
  const { data: s } = useSuspenseQuery(queries.standard(id));
  const { data: suggestions } = useSuspenseQuery(queries.proposals);
  const isAdmin = org.role === "admin";
  const [now] = s.versions;
  return (
    <>
      <PageHeader
        back={<Back to="/policies">Policies</Back>}
        title={s.title}
        sub={`Version ${s.version}. ${now ? by(now) : ""}`}
      >
        {isAdmin && <Delete standard={s} />}
        <Link to="/policies/$id/edit" params={{ id }} className={isAdmin ? "btn btn-primary" : "btn"}>
          {isAdmin ? "Edit" : "Suggest a change"}
        </Link>
      </PageHeader>
      <SuggestionList
        title="Suggested changes"
        suggestions={suggestions.filter((p) => p.standard.id === id && p.state === "waiting")}
      />
      <Body content={s} names={s.names} />
      {s.checks.length > 0 && <Results standard={s} />}
      <AgentText standard={s} />
      <Versions standard={s} />
    </>
  );
}

const isFor = (s: Standard) => (r: StandardResult) => r.standardId === s.id;
/** Which apps break it, or couldn't be checked. */
function Results({ standard: s }: { standard: Standard }) {
  const { org } = useMe();
  const { data } = useQuery(queries.standardResults);
  if (!data) return null;
  const some = data.filter(isFor(s));
  return (
    <section className="card overflow-hidden" aria-labelledby="breaks">
      <div className="px-4 py-3">
        <h2 id="breaks">Apps that break it or couldn't be checked</h2>
        <p className="small muted">
          {some.length ? "" : "None that Palouse knows of. "}
          {org.role === "member" ? "You only see apps that you added or own. " : ""}A change to this policy counts from
          each app's next scan.
        </p>
      </div>
      <ul>
        {some.map(({ app, findings, unchecked }) => (
          <li key={app.id} className="border-t border-(--line)">
            <Link to="/apps/$id" params={{ id: app.id }} className="finding-row flex-wrap">
              <span className="min-w-0 flex-auto font-semibold [overflow-wrap:anywhere]">{app.name}</span>
              <span>
                {[findings > 0 && plural(findings, "finding"), unchecked && "Not everything could be checked"]
                  .filter(Boolean)
                  .join(". ")}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Which apps the checks would find something in, for whoever is about to publish them. */
export function Preview({ content }: { content: Pick<StandardContent, "appliesTo" | "checks"> }) {
  const [asked, setAsked] = useState(content);
  const wanted = JSON.stringify([content.appliesTo, content.checks]);
  // Waits until they stop typing.
  useEffect(() => {
    const [appliesTo, checks] = JSON.parse(wanted);
    const later = setTimeout(() => setAsked({ appliesTo, checks }), 400);
    return () => clearTimeout(later);
  }, [wanted]);
  const input = previewChecksInput.safeParse({
    appliesTo: asked.appliesTo,
    checks: filledChecks(asked.checks),
  });
  const ready = input.success && input.data.checks.length > 0;
  const { data, error } = useQuery({
    queryKey: ["standard-preview", input.data],
    queryFn: () => api.previewChecks(input.data as StandardContent),
    enabled: ready,
    placeholderData: keepPreviousData,
  });
  if (!ready) return null;
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="preview">
      <h2 id="preview">Apps that would break it</h2>
      {error && <Alert>{error.message}</Alert>}
      {data ? (
        <PreviewResult preview={data} packages={input.data.checks.some((c) => isPackageCheck(c.kind))} />
      ) : (
        !error && <Loading />
      )}
    </section>
  );
}
/** Leaves out rows that nobody filled in, and empty lines. */
export const filledChecks = (checks: StandardContent["checks"]) =>
  checks.map((c) => ({ ...c, names: c.names.map((n) => n.trim()).filter(Boolean) })).filter((c) => c.names.length);

function PreviewResult({ preview: p, packages }: { preview: ChecksPreview; packages: boolean }) {
  if (!p.apps && !p.unsure) return <p>None. The policy isn't for any app that's here now.</p>;
  return (
    <div className="flex flex-col gap-3" role="status">
      {packages && (
        <p>
          {p.breaks.length
            ? `${plural(p.breaks.length, "app")} of the ${p.apps} that it's for, going by the packages in their last scan.`
            : p.unknown.length
              ? "None that Palouse knows of."
              : "None, going by the packages in their last scan."}
        </p>
      )}
      {p.breaks.length > 0 && (
        <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto" aria-label="Apps that would break it">
          {p.breaks.map((b) => (
            <li key={b.app.id} className="[overflow-wrap:anywhere]">
              <strong className="font-semibold">{b.app.name}</strong>
              <span className="muted">
                : {b.what.slice(0, 5).join(", ")}
                {b.what.length > 5 && ` and ${b.what.length - 5} more`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {p.unknown.length > 0 && (
        <p className="[overflow-wrap:anywhere]">
          Palouse doesn't know all the packages of{" "}
          {p.unknown.length > 5
            ? `${p.unknown.length} apps`
            : new Intl.ListFormat("en").format(p.unknown.map((a) => a.name))}
          , so {p.unknown.length === 1 ? "it" : "they"} could break it too.
        </p>
      )}
      {p.unsure > 0 && (
        <p>
          Palouse can't tell whether it's for {plural(p.unsure, "app")}, because something about{" "}
          {p.unsure === 1 ? "it" : "them"} isn't known.
        </p>
      )}
      {p.later && <p>What apps import and which addresses they call is only known after their next scan.</p>}
    </div>
  );
}

function Delete({ standard: s }: { standard: Standard }) {
  const [sure, setSure] = useState(false);
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api.deleteStandard(s.id),
    onSuccess: async () => {
      await navigate({ to: "/policies" });
      queryClient.removeQueries({ queryKey: queries.standard(s.id).queryKey });
      await refreshStandards();
    },
  });
  if (!sure) {
    return (
      <button type="button" className="btn" onClick={() => setSure(true)}>
        Delete
      </button>
    );
  }
  return (
    <>
      {remove.error && <Alert>{remove.error.message}</Alert>}
      <button type="button" className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
        Delete for everyone
      </button>
      <button type="button" className="btn" onClick={() => setSure(false)}>
        Keep it
      </button>
    </>
  );
}

const AgentText = ({ standard }: { standard: Standard }) => (
  <section className="card overflow-hidden" aria-labelledby="agent-text">
    <h2 id="agent-text" className="px-5 py-3">
      What a coding agent gets
    </h2>
    <pre className="m-0 border-t border-(--line) bg-(--sunken) px-5 py-4 font-(family-name:--font-mono) text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {standardText(standard)}
    </pre>
  </section>
);

const Versions = ({ standard: s }: { standard: StandardPage }) => (
  <section className="card overflow-hidden" aria-labelledby="versions">
    <h2 id="versions" className="border-b border-(--line) px-4 py-3">
      Versions
    </h2>
    <ul>
      {s.versions.map((v) => (
        <li key={v.version} className="border-b border-(--line) last:border-0">
          <Link
            to="/policies/$id/versions/$version"
            params={{ id: s.id, version: String(v.version) }}
            className="finding-row"
          >
            <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
              <span className="font-semibold">
                Version {v.version}
                {v.version === s.version && ", live"}
              </span>
              {v.note && <span>{v.note}</span>}
              <span className="small muted">{by(v)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  </section>
);

export function StandardOldVersion() {
  const { id, version } = useParams({ from: "/shell/policies/$id/versions/$version" });
  const { org } = useMe();
  const navigate = useNavigate();
  const { data: s } = useSuspenseQuery(queries.standard(id));
  const { data: v, error } = useQuery(queries.standardVersion(id, version));
  const back = useMutation({
    mutationFn: () => {
      if (!v) throw new Error("It isn't loaded yet");
      return api.publishStandard(id, { ...contentOf(v), note: `Back to version ${v.version}`, basedOn: s.version });
    },
    onSuccess: async () => {
      await refreshStandards();
      await navigate({ to: "/policies/$id", params: { id } });
    },
    onError: refreshStandards,
  });
  const isLive = v?.version === s.version;
  return (
    <>
      <PageHeader
        back={
          <Back to="/policies/$id" params={{ id }}>
            {s.title}
          </Back>
        }
        title={`Version ${version}`}
        sub={v ? `${by(v)}${isLive ? " This is the live version." : ""}` : ""}
      >
        {v && org.role === "admin" && !isLive && standardChanges(contentOf(s), contentOf(v)).length > 0 && (
          <button type="button" className="btn" disabled={back.isPending} onClick={() => back.mutate()}>
            Go back to this version
          </button>
        )}
      </PageHeader>
      {(error ?? back.error) && <Alert>{(error ?? back.error)?.message}</Alert>}
      {!v && !error && <Loading />}
      {v && (
        <>
          {v.note && <p className="card p-5 [overflow-wrap:anywhere]">{v.note}</p>}
          {!isLive && (
            <Changes
              from={s}
              to={v}
              names={{ ...s.names, ...v.names }}
              title={`What going back would change in version ${s.version}`}
            />
          )}
          <Body content={v} names={v.names} />
        </>
      )}
    </>
  );
}

const STATE: Record<ProposalState, [tone: string, icon: IconName, label: string]> = {
  waiting: ["medium", "wait", "Waiting"],
  published: ["ok", "ok", "Published"],
  declined: ["critical", "block", "Declined"],
  withdrawn: ["muted", "none", "Taken back"],
};
function State({ state }: { state: ProposalState }) {
  const [tone, icon, label] = STATE[state];
  return (
    <span className={`pill pill-${tone}`}>
      <Icon name={icon} size={14} />
      {label}
    </span>
  );
}
/** An agent's name is its own choice, so it never stands without the person it worked for. */
const sender = (p: StandardProposal) => {
  const who = p.isYours ? "you" : p.proposedBy;
  return p.agent ? `the agent ${p.agent}, working for ${who}` : who;
};

export function SuggestionList({ title, suggestions }: { title: string; suggestions: StandardProposal[] }) {
  if (!suggestions.length) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1">
        {title} ({suggestions.length})
      </h2>
      <ul className="card overflow-hidden" aria-label={title}>
        {suggestions.map((p) => (
          <li key={p.id} className="border-b border-(--line) last:border-0">
            <Link to="/policies/suggestions/$id" params={{ id: p.id }} className="finding-row flex-wrap">
              <span className="flex min-w-0 flex-[1_1_220px] flex-col [overflow-wrap:anywhere]">
                <span className="font-semibold">{p.standard.title}</span>
                <span className="line-clamp-2">{p.reason}</span>
                <span className="small muted">
                  {p.basedOn ? "Change" : "New policy"} from {sender(p)}, {formatMoment(p.createdAt)}
                </span>
              </span>
              <State state={p.state} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Suggestion() {
  const { id } = useParams({ from: "/shell/policies/suggestions/$id" });
  const { org } = useMe();
  const { data: p } = useSuspenseQuery(queries.proposal(id));
  const waiting = p.state === "waiting";
  // While it waits, what counts is what publishing would do now. After that, what they sent.
  const [from, to] = waiting && p.live ? [p.live.content, p.merged] : [p.base, p.suggested];
  return (
    <>
      <PageHeader
        back={<Back to="/policies">Policies</Back>}
        title={p.standard.title}
        sub={`${p.basedOn ? "A change" : "A new policy"}, suggested by ${sender(p)} on ${formatMoment(p.createdAt)}.`}
      >
        <State state={p.state} />
      </PageHeader>
      {p.agent && waiting && (
        <p className="card p-5">
          A coding agent wrote this. Read it closely, because every agent will follow it once it's published.
        </p>
      )}
      <section className="card flex flex-col gap-1 p-5">
        <h2>Why</h2>
        <p className="max-w-[72ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{p.reason}</p>
      </section>
      {p.decision && p.state !== "withdrawn" && (
        <section className="card flex flex-col gap-1 p-5">
          <h2>{STATE[p.state][2]}</h2>
          {p.decision.note && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{p.decision.note}</p>}
          <p className="small muted">
            {p.decision.by}, {formatMoment(p.decision.at)}
          </p>
        </section>
      )}
      {waiting && p.since.length > 0 && (
        <p className="card p-5">
          This was written from version {p.basedOn}, and version {p.live?.version} is live now. {fieldNames(p.since)}{" "}
          changed since.{" "}
          {p.conflicts.length
            ? `The suggestion changes ${fieldNames(p.conflicts).toLowerCase()} too, so publishing it replaces what's there now.`
            : "Publishing this keeps that."}
        </p>
      )}
      {from ? (
        <Changes
          from={from}
          to={to}
          names={p.names}
          title={waiting ? "What publishing changes" : "What they wanted to change"}
        />
      ) : (
        <Body content={to} names={p.names} />
      )}
      {waiting && org.role === "admin" && <Preview content={p.merged} />}
      {waiting && org.role === "admin" && <Answer suggestion={p} />}
      {waiting && p.isYours && <TakeBack id={p.id} />}
      {p.standard.id && p.live && (
        <Link to="/policies/$id" params={{ id: p.standard.id }} className="inline-flex min-h-6 items-center px-1">
          See the policy as it is now
        </Link>
      )}
    </>
  );
}

function Answer({ suggestion: p }: { suggestion: StandardProposalDetail }) {
  const navigate = useNavigate();
  const [declining, setDeclining] = useState(false);
  const publish = useMutation({
    mutationFn: (note: string) => {
      const input = { ...contentOf(p.merged), note, proposalId: p.id };
      return p.standard.id && p.live
        ? api.publishStandard(p.standard.id, { ...input, basedOn: p.live.version })
        : api.createStandard(input);
    },
    onSuccess: async ({ id }) => {
      await refreshStandards();
      await navigate({ to: "/policies/$id", params: { id } });
    },
    // Something changed in between. This shows what, before they try again.
    onError: refreshStandards,
  });
  const decline = useMutation({
    mutationFn: (note: string) => api.declineProposal(p.id, note),
    onSettled: refreshStandards,
  });
  return (
    <form
      className="card flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const note = String(new FormData(e.currentTarget).get("note"));
        (declining ? decline : publish).mutate(note);
      }}
    >
      <h2>{declining ? "Decline this suggestion" : "Publish this suggestion"}</h2>
      {declining ? (
        <TextArea
          key="why"
          label="Why not?"
          name="note"
          maxLength={1_000}
          rows={3}
          required
          hint={p.isYours ? undefined : `${p.proposedBy} can read this.`}
        />
      ) : (
        <TextField key="note" label="Note" name="note" maxLength={500} hint="Goes with the version, for everyone." />
      )}
      {(publish.error ?? decline.error) && <Alert>{(publish.error ?? decline.error)?.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {declining ? (
          <>
            <button type="submit" className="btn danger" disabled={decline.isPending}>
              Decline
            </button>
            <button type="button" className="btn" onClick={() => setDeclining(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="submit" className="btn btn-primary" disabled={publish.isPending}>
              Publish
            </button>
            <Link to="/policies/suggestions/$id/edit" params={{ id: p.id }} className="btn">
              Change it first
            </Link>
            <button type="button" className="btn" onClick={() => setDeclining(true)}>
              Decline
            </button>
          </>
        )}
      </div>
    </form>
  );
}

function TakeBack({ id }: { id: string }) {
  const withdraw = useMutation({ mutationFn: () => api.withdrawProposal(id), onSettled: refreshStandards });
  return (
    <div className="flex flex-col items-start gap-2 px-1">
      {withdraw.error && <Alert>{withdraw.error.message}</Alert>}
      <button type="button" className="btn" disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>
        Take back my suggestion
      </button>
    </div>
  );
}
