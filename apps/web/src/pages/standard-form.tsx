import {
  BUILDER_TOOLS,
  type BuilderTool,
  CHECK_KINDS,
  CHECK_LABEL,
  CLASSIFICATIONS,
  mergeStandard,
  RISK_TIERS,
  SEVERITIES,
  STANDARD_TOPICS,
  type StandardContent,
  standardContent,
} from "@palouse/schemas";
import { Alert, Icon, SelectField, TextArea, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { api, queries } from "../api.ts";
import { CLASS_LABEL, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { contentOf, fieldNames, filledChecks, Preview, refreshStandards, SEVERITY } from "./standard.tsx";

/** Everything left empty. The guidance has to be written before it can be sent. */
const EMPTY: StandardContent = { ...standardContent.parse({ title: "x", guidance: "x" }), title: "", guidance: "" };
type Topic = (typeof STANDARD_TOPICS)[number];

export function NewStandard() {
  const { org } = useMe();
  const navigate = useNavigate();
  const [topic, setTopic] = useState<Topic | null>();
  const isAdmin = org.role === "admin";
  const title = isAdmin ? "Add a policy" : "Suggest a policy";
  const send = async (content: StandardContent, words: string) => {
    if (isAdmin) {
      const { id } = await api.createStandard({ ...content, note: words });
      await refreshStandards();
      return navigate({ to: "/policies/$id", params: { id } });
    }
    const { id } = await api.proposeStandard({ standardId: null, basedOn: null, content, reason: words });
    await refreshStandards();
    return navigate({ to: "/policies/suggestions/$id", params: { id } });
  };
  return (
    <>
      <PageHeader
        back={<Back to="/policies">Policies</Back>}
        title={title}
        sub={isAdmin ? "Everyone can read it once you publish it." : "An admin reads it, and can publish it."}
      />
      {topic === undefined ? (
        <section className="flex max-w-[640px] flex-col gap-2">
          <h2 className="px-1">What is it about?</h2>
          <p className="px-1">Each topic comes with questions to help you write it.</p>
          <ul className="card overflow-hidden" aria-label="Topics">
            {STANDARD_TOPICS.map((t) => (
              <li key={t.title} className="border-b border-(--line)">
                <button
                  type="button"
                  className="finding-row w-full cursor-pointer text-left"
                  onClick={() => setTopic(t)}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold">{t.title}</span>
                    <span className="small muted">{t.questions[0]}</span>
                  </span>
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                className="finding-row w-full cursor-pointer text-left font-semibold"
                onClick={() => setTopic(null)}
              >
                Something else
              </button>
            </li>
          </ul>
        </section>
      ) : (
        <>
          {topic && (
            <section className="card flex max-w-[640px] flex-col gap-2 p-5">
              <h2>Questions to answer</h2>
              <ul className="ml-4 flex list-disc flex-col gap-1">
                {topic.questions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
              <p className="muted">For example: "{topic.example}"</p>
            </section>
          )}
          <StandardForm start={{ ...EMPTY, topic: topic?.title ?? "" }} publishes={isAdmin} send={send} />
        </>
      )}
    </>
  );
}

export function EditStandard() {
  const { id } = useParams({ from: "/shell/policies/$id/edit" });
  const { org } = useMe();
  const navigate = useNavigate();
  const { data: live } = useSuspenseQuery(queries.standard(id));
  const isAdmin = org.role === "admin";
  return (
    <Editing
      live={{ version: live.version, content: contentOf(live) }}
      names={live.names}
      title={isAdmin ? `Edit ${live.title}` : `Suggest a change to ${live.title}`}
      back={
        <Back to="/policies/$id" params={{ id }}>
          {live.title}
        </Back>
      }
      publishes={isAdmin}
      send={async (content, words, basedOn) => {
        if (isAdmin) {
          await api.publishStandard(id, { ...content, note: words, basedOn });
          await refreshStandards();
          return navigate({ to: "/policies/$id", params: { id } });
        }
        const made = await api.proposeStandard({ standardId: id, basedOn, content, reason: words });
        await refreshStandards();
        return navigate({ to: "/policies/suggestions/$id", params: { id: made.id } });
      }}
    />
  );
}

/** For an admin who wants to publish a suggestion, but not word for word. */
export function EditSuggestion() {
  const { id } = useParams({ from: "/shell/policies/suggestions/$id/edit" });
  const { org } = useMe();
  const navigate = useNavigate();
  const { data: p } = useSuspenseQuery(queries.proposal(id));
  const back = (
    <Back to="/policies/suggestions/$id" params={{ id }}>
      The suggestion
    </Back>
  );
  if (org.role !== "admin" || p.state !== "waiting") {
    return (
      <PageHeader back={back} title={p.standard.title} sub="This can't be changed anymore, or only by an admin." />
    );
  }
  return (
    <Editing
      live={p.live}
      start={p.merged}
      names={p.names}
      title={`Change the suggestion for ${p.standard.title}`}
      back={back}
      publishes
      send={async (content, words, basedOn) => {
        const input = { ...content, note: words, proposalId: id };
        const made = p.standard.id
          ? await api.publishStandard(p.standard.id, { ...input, basedOn })
          : await api.createStandard(input);
        await refreshStandards();
        return navigate({ to: "/policies/$id", params: { id: made.id } });
      }}
    />
  );
}

type Version = { version: number; content: StandardContent };
/** Keeps what someone wrote when another version is published meanwhile, and helps to put it on top of that. */
function Editing({
  live,
  start,
  title,
  back,
  send,
  ...rest
}: {
  live: Version | null;
  start?: StandardContent;
  names: Record<string, string>;
  title: string;
  back: React.ReactNode;
  publishes: boolean;
  send: (content: StandardContent, words: string, basedOn: number) => Promise<unknown>;
}) {
  const [base, setBase] = useState(live);
  const [content, setContent] = useState(start ?? live?.content ?? EMPTY);
  const [replaced, setReplaced] = useState<string>();
  // A suggestion may be based on an older version, so this only matters to whoever publishes.
  const moved = rest.publishes && live && base && live.version !== base.version;
  return (
    <>
      <PageHeader
        back={back}
        title={title}
        sub={
          rest.publishes
            ? "Publishing makes a new version. The old ones stay."
            : "Nothing changes until an admin agrees."
        }
      />
      {moved && (
        <Alert>
          Someone published version {live.version} while you were editing. What you wrote is still here.
          <span className="mt-2 flex">
            <button
              type="button"
              className="btn"
              onClick={() => {
                const { merged, conflicts } = mergeStandard(base.content, live.content, content);
                setContent(merged);
                setBase(live);
                setReplaced(conflicts.length ? fieldNames(conflicts) : undefined);
              }}
            >
              Put my changes on top of it
            </button>
          </span>
        </Alert>
      )}
      {replaced && (
        <p role="status" className="card max-w-[640px] p-5">
          You both changed this: {replaced.toLowerCase()}. Yours is below, and replaces theirs when you publish.
        </p>
      )}
      <StandardForm
        {...rest}
        value={content}
        onChange={setContent}
        blocked={!!moved}
        send={(c, words) => send(c, words, base?.version ?? 0)}
      />
    </>
  );
}

function StandardForm({
  start = EMPTY,
  value,
  onChange,
  names = {},
  publishes,
  blocked,
  send,
}: {
  start?: StandardContent;
  value?: StandardContent;
  onChange?: (content: StandardContent) => void;
  names?: Record<string, string>;
  publishes: boolean;
  blocked?: boolean;
  send: (content: StandardContent, words: string) => Promise<unknown>;
}) {
  const [own, setOwn] = useState(start);
  const c = value ?? own;
  const set = (more: Partial<StandardContent>) => (onChange ?? setOwn)({ ...c, ...more });
  const aim = (more: Partial<StandardContent["appliesTo"]>) => set({ appliesTo: { ...c.appliesTo, ...more } });
  const save = useMutation({
    mutationFn: (words: string) => {
      // A row that was added and never filled in says nothing.
      const filled = (list: StandardContent["use"]) => list.filter((x) => x.name.trim() || x.package || x.note);
      return send({ ...c, use: filled(c.use), avoid: filled(c.avoid), checks: filledChecks(c.checks) }, words);
    },
    onError: refreshStandards,
  });
  const { data: teams = [] } = useQuery(queries.teams);
  const { data: people = [] } = useQuery(queries.people);
  const { data: systems = [] } = useQuery(queries.systems);
  /** What's chosen already stays in the list after it's deleted, so that it can be taken off. */
  const withGone = (list: { id: string; name: string }[], chosen: string[]) => [
    ...list.map(({ id, name }) => [id, name] as const),
    ...chosen
      .filter((id) => !list.some((x) => x.id === id))
      .map((id) => [id, names[id] ?? "One that was deleted"] as const),
  ];
  const owner = c.owner ? `${c.owner.kind}:${c.owner.id}` : "";
  const ownerKnown = !c.owner || [...teams, ...people].some((x) => x.id === c.owner?.id);
  return (
    <form
      className="flex max-w-[640px] flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(String(new FormData(e.currentTarget).get("words")));
      }}
    >
      <section className="card flex flex-col gap-4 p-5" aria-label="What it says">
        <TextField
          label="Title"
          value={c.title}
          onChange={(e) => set({ title: e.target.value })}
          maxLength={120}
          required
        />
        <TextField
          label="Topic"
          hint="Policies with the same topic are listed together."
          value={c.topic}
          onChange={(e) => set({ topic: e.target.value })}
          maxLength={60}
          list="topics"
        />
        <datalist id="topics">
          {STANDARD_TOPICS.map((t) => (
            <option key={t.title} value={t.title} />
          ))}
        </datalist>
        <TextArea
          label="What builders should do"
          value={c.guidance}
          onChange={(e) => set({ guidance: e.target.value })}
          maxLength={4_000}
          rows={6}
          hint="Say what to do and how. Don't put passwords or keys here."
          required
        />
        <Rows title="Use" list={c.use} onChange={(use) => set({ use })} />
        <Rows title="Avoid" list={c.avoid} onChange={(avoid) => set({ avoid })} />
      </section>
      <Checks list={c.checks} onChange={(checks) => set({ checks })} />
      <section className="card flex flex-col gap-4 p-5" aria-labelledby="who-for">
        <div>
          <h2 id="who-for">Who it's for</h2>
          <p className="small muted">
            Leave everything open for every app. If you choose in more than one list, an app has to fit each of them.
          </p>
        </div>
        <Several
          title="Risk tiers"
          options={RISK_TIERS.map((t) => [t, TIER_LABEL[t]] as const)}
          chosen={c.appliesTo.riskTiers}
          onChange={(riskTiers) => aim({ riskTiers })}
        />
        <Several
          title="Data"
          options={CLASSIFICATIONS.map((d) => [d, CLASS_LABEL[d]] as const)}
          chosen={c.appliesTo.data}
          onChange={(data) => aim({ data })}
        />
        <Several
          title="Built with"
          options={Object.entries(BUILDER_TOOLS).filter(([k]) => k !== "unknown") as [BuilderTool, string][]}
          chosen={c.appliesTo.builderTools}
          onChange={(builderTools) => aim({ builderTools })}
        />
        <Several
          title="Teams"
          options={withGone(teams, c.appliesTo.teamIds)}
          chosen={c.appliesTo.teamIds}
          onChange={(teamIds) => aim({ teamIds })}
        />
        <Several
          title="Systems"
          options={withGone(systems, c.appliesTo.systemIds)}
          chosen={c.appliesTo.systemIds}
          onChange={(systemIds) => aim({ systemIds })}
        />
        <label className="flex min-h-6 cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0 accent-(--primary)"
            checked={c.required}
            onChange={(e) => set({ required: e.target.checked })}
          />
          <span>
            Required
            <span className="small muted block">
              Coding agents always get it in full. Others are shortened when there's a lot to read.
            </span>
          </span>
        </label>
        <SelectField
          label="Owner"
          hint="Who to ask about it."
          value={owner}
          onChange={(e) => {
            const [kind, id] = e.target.value.split(":");
            set({ owner: id && (kind === "team" || kind === "person") ? { kind, id } : null });
          }}
        >
          <option value="">Nobody</option>
          {!ownerKnown && c.owner && <option value={owner}>{names[c.owner.id] ?? "One that was deleted"}</option>}
          {teams.length > 0 && (
            <optgroup label="Teams">
              {teams.map((t) => (
                <option key={t.id} value={`team:${t.id}`}>
                  {t.name}
                </option>
              ))}
            </optgroup>
          )}
          {people.length > 0 && (
            <optgroup label="People">
              {people.map((p) => (
                <option key={p.id} value={`person:${p.id}`}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          )}
        </SelectField>
      </section>
      {publishes && <Preview content={c} />}
      <section className="card flex flex-col items-start gap-4 p-5" aria-label={publishes ? "Publish" : "Send"}>
        <div className="w-full">
          {publishes ? (
            <TextField label="Note" name="words" maxLength={500} hint="What changed and why. Everyone can read it." />
          ) : (
            <TextArea
              label="Why?"
              name="words"
              maxLength={1_000}
              rows={3}
              required
              hint="Only you and the admins can read this."
            />
          )}
        </div>
        {save.error && <Alert>{save.error.message}</Alert>}
        <button type="submit" className="btn btn-primary" disabled={save.isPending || blocked}>
          {publishes ? "Publish" : "Send suggestion"}
        </button>
      </section>
    </form>
  );
}

const hintFor = (kind: StandardContent["checks"][number]["kind"]) =>
  kind.endsWith("_package")
    ? "The name in a package list, one on each line. End with a star for all that start the same, such as @aws-sdk/*."
    : kind.endsWith("_import")
      ? "What the code imports, one on each line, such as firebase/auth."
      : "The host, one on each line, such as api.example.com or *.example.com. Leave out https and the path.";
/** What a scan looks for. Without any, the policy is guidance. */
function Checks({
  list,
  onChange,
}: {
  list: StandardContent["checks"];
  onChange: (list: StandardContent["checks"]) => void;
}) {
  const change = (at: number, more: Partial<StandardContent["checks"][number]>) =>
    onChange(list.map((x, i) => (i === at ? { ...x, ...more } : x)));
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="checks">
      <div>
        <h2 id="checks">What Palouse checks</h2>
        <p className="small muted">
          Every scan can look for packages, imports and web addresses. Without a check, the policy is guidance.
        </p>
      </div>
      {list.map((x, i) => (
        <fieldset
          // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the list until it's saved
          key={i}
          className="flex flex-col gap-3 rounded-(--radius-control) border border-(--line) p-3"
          aria-label={`Check ${i + 1}`}
        >
          <SelectField
            label="An app that follows it"
            value={x.kind}
            onChange={(e) => change(i, { kind: e.target.value as typeof x.kind })}
          >
            {CHECK_KINDS.map((k) => (
              <option key={k} value={k}>
                {CHECK_LABEL[k]}
              </option>
            ))}
          </SelectField>
          <TextArea
            label="Names"
            hint={hintFor(x.kind)}
            value={x.names.join("\n")}
            onChange={(e) => change(i, { names: e.target.value.split("\n") })}
            rows={3}
            autoCapitalize="off"
            spellCheck={false}
          />
          <SelectField
            label="Severity"
            value={x.severity}
            onChange={(e) => change(i, { severity: e.target.value as typeof x.severity })}
          >
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>
                {SEVERITY[s]}
              </option>
            ))}
          </SelectField>
          <button type="button" className="btn self-start" onClick={() => onChange(list.filter((_, at) => at !== i))}>
            Remove
          </button>
        </fieldset>
      ))}
      {list.length < 10 && (
        <button
          type="button"
          className="btn self-start"
          onClick={() => onChange([...list, { kind: "forbid_package", names: [], severity: "medium" }])}
        >
          <Icon name="plus" />
          Add a check
        </button>
      )}
    </section>
  );
}

function Rows({
  title,
  list,
  onChange,
}: {
  title: "Use" | "Avoid";
  list: StandardContent["use"];
  onChange: (list: StandardContent["use"]) => void;
}) {
  const change = (at: number, more: Partial<StandardContent["use"][number]>) =>
    onChange(list.map((x, i) => (i === at ? { ...x, ...more } : x)));
  const about = title.toLowerCase();
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-semibold">{title}</legend>
      {list.map((x, i) => (
        <fieldset
          // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place in the list until it's saved
          key={i}
          className="flex flex-col gap-3 rounded-(--radius-control) border border-(--line) p-3"
          aria-label={`${title} ${i + 1}`}
        >
          <TextField
            label="Name"
            value={x.name}
            onChange={(e) => change(i, { name: e.target.value })}
            maxLength={120}
            required={!!(x.package || x.note)}
          />
          <TextField
            label="Package"
            value={x.package}
            onChange={(e) => change(i, { package: e.target.value })}
            maxLength={214}
            autoCapitalize="off"
            spellCheck={false}
          />
          <TextField
            label="Note on this"
            value={x.note}
            onChange={(e) => change(i, { note: e.target.value })}
            maxLength={300}
          />
          <button type="button" className="btn self-start" onClick={() => onChange(list.filter((_, at) => at !== i))}>
            Remove
          </button>
        </fieldset>
      ))}
      {list.length < 20 && (
        <button
          type="button"
          className="btn self-start"
          onClick={() => onChange([...list, { name: "", package: "", note: "" }])}
        >
          <Icon name="plus" />
          Add something to {about}
        </button>
      )}
    </fieldset>
  );
}

/** Any number from a list. Folded up, because most policies leave most of them open. */
function Several<T extends string>({
  title,
  options,
  chosen,
  onChange,
}: {
  title: string;
  options: readonly (readonly [value: T, label: string])[];
  chosen: T[];
  onChange: (chosen: T[]) => void;
}) {
  if (!options.length) return null;
  const labels = options.filter(([v]) => chosen.includes(v)).map(([, label]) => label);
  return (
    <details>
      <summary className="min-h-6 cursor-pointer pointer-coarse:min-h-11 pointer-coarse:py-2.5">
        <span className="font-semibold">{title}</span>:{" "}
        <span className="[overflow-wrap:anywhere]">{labels.join(", ") || "Any"}</span>
      </summary>
      <ul className="mt-2 flex max-h-72 flex-col overflow-y-auto" aria-label={title}>
        {options.map(([v, label]) => (
          <li key={v}>
            <label className="flex min-h-8 cursor-pointer items-center gap-3 pointer-coarse:min-h-11">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-(--primary)"
                checked={chosen.includes(v)}
                onChange={(e) => onChange(e.target.checked ? [...chosen, v] : chosen.filter((x) => x !== v))}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
            </label>
          </li>
        ))}
      </ul>
    </details>
  );
}
