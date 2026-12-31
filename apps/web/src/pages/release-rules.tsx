import type { PolicyView, ReleaseOutcome, RulesInWords, RulesPreview } from "@palouse/schemas";
import { Alert, Status, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { formatMoment, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { lineDiff } from "../line-diff.ts";
import { OUTCOME_STATUS } from "./findings.tsx";

/** Kept in this browser tab, so that looking at an app halfway doesn't lose the work. */
type Draft = { yaml: string; basedOn: number | null };
const keyOf = (organizationId: string) => `palouse-rules-${organizationId}`;
function readDraft(organizationId: string): Draft | null {
  try {
    const found = JSON.parse(sessionStorage.getItem(keyOf(organizationId)) ?? "null");
    return typeof found?.yaml === "string" ? found : null;
  } catch {
    return null;
  }
}
const keepDraft = (organizationId: string, draft: Draft | null) =>
  draft
    ? sessionStorage.setItem(keyOf(organizationId), JSON.stringify(draft))
    : sessionStorage.removeItem(keyOf(organizationId));

const nameOf = (version: number | null) => (version ? `version ${version}` : "the rules that Palouse comes with");
const published = (v: Pick<PolicyView, "publishedAt" | "publishedBy">) =>
  v.publishedAt ? `Published by ${v.publishedBy ?? "someone who left"} on ${formatMoment(v.publishedAt)}.` : "";

export function ReleaseRules() {
  const { org } = useMe();
  const { data: live } = useSuspenseQuery(queries.policy);
  const [draft, setDraft] = useState(() => readDraft(org.id));
  const [done, setDone] = useState<number | null>(null);
  const change = (next: Draft | null) => {
    keepDraft(org.id, next);
    setDraft(next);
    setDone(null);
  };
  if (draft && org.role === "admin") {
    return (
      <Editor
        live={live}
        draft={draft}
        change={change}
        onDone={(version) => {
          change(null);
          setDone(version);
        }}
      />
    );
  }
  return (
    <>
      <PageHeader
        title="Release rules"
        sub={
          live.version
            ? `Version ${live.version}. ${published(live)}`
            : "These are the rules that Palouse comes with. Nobody has changed them yet."
        }
      >
        {org.role === "admin" && (
          <button
            type="button"
            className="btn btn-primary max-lg:hidden"
            onClick={() => change({ yaml: live.yaml, basedOn: live.version })}
          >
            Change the rules
          </button>
        )}
      </PageHeader>
      {done && (
        <p role="status" className="px-1">
          Version {done} is live, and counts for every app.
        </p>
      )}
      <div className="px-1">
        <p className="max-w-[70ch]">
          These decide whether an app can be released. What counts depends on its risk tier. Policies say how to build,
          and don't stop a release.
        </p>
        <Link to="/policies" className="inline-flex min-h-6 items-center">
          See the policies
        </Link>
      </div>
      {org.role === "admin" && <LargerScreen />}
      <Words words={live.words} />
      <History live={live} />
    </>
  );
}

const LargerScreen = () => (
  <p className="card max-w-[70ch] p-5 lg:hidden">
    Writing rules needs a larger screen. Here you can read them, compare versions and go back to an earlier one.
  </p>
);

/** The rules as sentences. With `before`, marks what wasn't there. */
function Words({ words, before }: { words: RulesInWords; before?: RulesInWords }) {
  return (
    <section className="flex flex-col gap-4" aria-label="What the rules say">
      <div className="grid items-start gap-4 lg:grid-cols-3">
        {words.tiers.map((t) => {
          const old = before?.tiers.find((b) => b.tier === t.tier);
          return (
            <section key={t.tier} className="card flex flex-col gap-3 p-5" aria-label={TIER_LABEL[t.tier]}>
              <h2>{TIER_LABEL[t.tier]}</h2>
              <Checks title="Stops a release" none="Nothing stops a release." list={t.blocks} before={old?.blocks} />
              <Checks title="Only warns" none="Nothing else gets a warning." list={t.warns} before={old?.warns} />
              <div>
                <h3 className="font-semibold">Approval</h3>
                <p>
                  {t.approval}
                  {old && old.approval !== t.approval && <New />}
                </p>
              </div>
            </section>
          );
        })}
      </div>
      <section className="card flex flex-col gap-2 p-5">
        <h2>For every app</h2>
        <ul className="flex max-w-[70ch] flex-col gap-1.5">
          {words.always.map((line) => (
            <li key={line}>
              {line}
              {before && !before.always.includes(line) && <New />}
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}
const New = () => <strong className="small ml-1.5">New</strong>;

function Checks({ title, none, list, before }: { title: string; none: string; list: string[]; before?: string[] }) {
  return (
    <div>
      <h3 className="font-semibold">{title}</h3>
      {list.length ? (
        <ul className="ml-4 flex list-disc flex-col gap-1">
          {list.map((line) => (
            <li key={line}>
              {line}
              {before && !before.includes(line) && <New />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{none}</p>
      )}
    </div>
  );
}

function Diff({ from, to, title, about }: { from: string; to: string; title: string; about: string }) {
  const lines = lineDiff(from, to);
  const count = (kind: string) => lines.filter((l) => l.kind === kind).length;
  const mark = { same: " ", added: "+", removed: "-" };
  return (
    <section className="card min-w-0 overflow-hidden" aria-labelledby="rules-diff">
      <div className="border-b border-(--line) px-5 py-3">
        <h2 id="rules-diff">{title}</h2>
        <p className="small muted">
          {about} {plural(count("added"), "line")} added, {count("removed")} removed.
        </p>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways, so the keyboard has to reach it */}
      <section className="overflow-x-auto py-2" aria-label="Changed lines" tabIndex={0}>
        <pre className="m-0 w-max min-w-full font-mono text-[13px] leading-5">
          {lines.map((l, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have nothing else that sets them apart
              key={i}
              className={`block px-5 ${l.kind === "added" ? "bg-(--okSoft) text-(--ok)" : l.kind === "removed" ? "bg-(--criticalSoft) text-(--critical)" : ""}`}
            >
              {l.kind !== "same" && <span className="sr-only">{l.kind === "added" ? "Added: " : "Removed: "}</span>}
              <span aria-hidden="true">{mark[l.kind]} </span>
              {l.text}
            </span>
          ))}
        </pre>
      </section>
    </section>
  );
}

function Editor({
  live,
  draft,
  change,
  onDone,
}: {
  live: PolicyView;
  draft: Draft;
  change: (draft: Draft | null) => void;
  onDone: (version: number) => void;
}) {
  const [settled, setSettled] = useState(draft.yaml);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(draft.yaml), 500);
    return () => clearTimeout(timer);
  }, [draft.yaml]);
  const same = draft.yaml === live.yaml;
  const preview = useQuery({
    queryKey: ["policy", "preview", settled],
    queryFn: () => api.previewRules(settled),
    // The apps can change while someone writes.
    staleTime: 0,
    gcTime: 0,
  });
  // What's shown is about the text as it is, or it could be published on the word of an older one.
  const current = settled === draft.yaml && !preview.isFetching ? preview.data : undefined;
  const last = useRef<Extract<RulesPreview, { valid: true }> | null>(null);
  if (preview.data?.valid) last.current = preview.data;
  const moved = draft.basedOn !== live.version;
  const next = (live.version ?? 0) + 1;
  const publish = useMutation({
    mutationFn: (note: string) => api.publishRules({ ...draft, note }),
    onSuccess: async ({ version }) => {
      await queryClient.invalidateQueries();
      onDone(version ?? next);
    },
    // Someone else may have published. That shows what's live now.
    onError: () => queryClient.invalidateQueries({ queryKey: queries.policy.queryKey, exact: true }),
  });
  const problems = current?.valid === false ? current.problems : [];
  return (
    <>
      <PageHeader title="Release rules" sub={`Draft of version ${next}. Until you publish it, nothing changes.`}>
        <button type="button" className="btn" onClick={() => change(null)}>
          Discard draft
        </button>
      </PageHeader>
      {moved && (
        <Alert>
          Someone published {nameOf(live.version)} after you started. Your draft is still here. Compare it with the live
          rules below, then choose which to go on with.
          <span className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => change({ ...draft, basedOn: live.version })}>
              Go on with my draft
            </button>
            <button type="button" className="btn" onClick={() => change({ yaml: live.yaml, basedOn: live.version })}>
              Start again from the live rules
            </button>
          </span>
        </Alert>
      )}
      {preview.error && <Alert>{preview.error.message}</Alert>}
      <Impact preview={current} same={same} />
      <div className="max-lg:hidden">
        <RulesText yaml={draft.yaml} problems={problems} onChange={(yaml) => change({ ...draft, yaml })} />
      </div>
      <LargerScreen />
      {!same && (
        <Diff
          from={live.yaml}
          to={draft.yaml}
          title="What you changed"
          about={`Compared with ${live.version ? `version ${live.version}, which is live` : nameOf(null)}.`}
        />
      )}
      {last.current && preview.data?.valid !== false && <Words words={last.current.words} before={live.words} />}
      {!same && (
        <form
          className="card flex max-w-[560px] flex-col items-start gap-4 p-5"
          onSubmit={(e) => {
            e.preventDefault();
            publish.mutate(String(new FormData(e.currentTarget).get("note")));
          }}
        >
          <h2>Publish version {next}</h2>
          <div className="w-full">
            <TextField
              label="Why are you changing the rules?"
              name="note"
              required
              maxLength={500}
              hint="Everyone in your organization can read this."
            />
          </div>
          {publish.error && <Alert>{publish.error.message}</Alert>}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={publish.isPending || moved || current?.valid !== true}
          >
            Publish version {next}
          </button>
        </form>
      )}
    </>
  );
}

/** No good scan can mean that one failed or that there never was one, so this says neither. */
const Result = ({ outcome }: { outcome: ReleaseOutcome }) =>
  outcome === "unknown" ? (
    <span className="pill pill-muted">Can't be judged</span>
  ) : (
    <Status status={OUTCOME_STATUS[outcome]} />
  );

function Impact({ preview, same }: { preview: RulesPreview | undefined; same: boolean }) {
  const title = !preview
    ? "Working out what would change"
    : !preview.valid
      ? "The rules have a mistake"
      : same
        ? "Nothing changed yet"
        : preview.changes.length
          ? `Publishing changes ${plural(preview.changes.length, "app")}`
          : "Publishing changes no app's status";
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="rules-impact">
      <div role="status">
        <h2 id="rules-impact">{title}</h2>
        {preview?.valid === false && <p>Fix {plural(preview.problems.length, "problem")} to see what would change.</p>}
        {preview?.valid && !same && (
          <p className="muted">
            {preview.same > 0 &&
              (preview.same === 1 ? "1 app keeps its status. " : `${preview.same} apps keep their status. `)}
            This looks at each app's last scan. Open pull requests keep their result until new code comes in.
          </p>
        )}
        {same && preview?.valid && <p>Change the rules below to see which apps they would affect.</p>}
      </div>
      {preview?.valid && preview.changes.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label="Apps that would change">
          {preview.changes.map((c) => (
            <li key={c.app.id} className="border-t border-(--line) pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to="/apps/$id"
                  params={{ id: c.app.id }}
                  className="min-h-6 font-semibold [overflow-wrap:anywhere]"
                >
                  {c.app.name}
                </Link>
                <Result outcome={c.from} />
                <span aria-hidden="true">→</span>
                <span className="sr-only">becomes</span>
                <Result outcome={c.to} />
              </div>
              <p className="small muted">
                {TIER_LABEL[c.riskTier]}
                {c.because.length > 0 && `. Blocked by: ${c.because.join(", ")}`}
              </p>
            </li>
          ))}
        </ul>
      )}
      {preview?.valid && preview.unjudged.length > 0 && (
        <details>
          <summary>
            {preview.unjudged.length === 1
              ? "1 app can't be judged, because it has no good scan"
              : `${preview.unjudged.length} apps can't be judged, because they have no good scan`}
          </summary>
          <p className="mt-2 [overflow-wrap:anywhere]">{preview.unjudged.map((a) => a.name).join(", ")}</p>
        </details>
      )}
    </section>
  );
}

function RulesText({
  yaml,
  problems,
  onChange,
}: {
  yaml: string;
  problems: { line: number | null; message: string }[];
  onChange: (yaml: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const lines = yaml.split("\n");
  const wrong = new Set(problems.map((p) => p.line));
  const goTo = (line: number) => {
    const start = lines.slice(0, line - 1).join("\n").length + (line > 1 ? 1 : 0);
    field.current?.focus();
    field.current?.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  };
  return (
    <section className="card overflow-hidden" aria-labelledby="rules-yaml">
      <div className="flex flex-wrap items-center gap-x-4 border-b border-(--line) px-5 py-3">
        <h2 id="rules-yaml">Rules as YAML</h2>
        <a href="/api/v1/policy/schema.json" className="small inline-flex min-h-6 items-center">
          JSON Schema for your editor
        </a>
      </div>
      {problems.length > 0 && (
        <ul id="rules-problems" className="flex flex-col gap-1 border-b border-(--line) px-5 py-3">
          {problems.map((p) => (
            <li key={`${p.line} ${p.message}`} className="flex flex-wrap items-baseline gap-x-2 text-(--critical)">
              {p.line && (
                <button
                  type="button"
                  className="min-h-6 cursor-pointer font-semibold underline"
                  onClick={() => goTo(p.line ?? 1)}
                >
                  Line {p.line}
                </button>
              )}
              <span className="[overflow-wrap:anywhere]">{p.message}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex font-mono text-[13px] leading-5 pointer-coarse:text-[16px] pointer-coarse:leading-6">
        <div aria-hidden="true" className="shrink-0 bg-(--sunken) py-2 text-right select-none">
          {lines.map((_, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: a line is its number
              key={i}
              className={`px-3 ${wrong.has(i + 1) ? "bg-(--criticalSoft) font-semibold text-(--critical)" : "text-(--muted)"}`}
            >
              {i + 1}
            </div>
          ))}
        </div>
        <textarea
          ref={field}
          className="min-w-0 flex-1 resize-none overflow-x-auto overflow-y-hidden bg-(--surface) px-3 py-2 -outline-offset-2 [font:inherit]"
          aria-labelledby="rules-yaml"
          aria-invalid={problems.length > 0}
          aria-describedby={problems.length ? "rules-problems" : undefined}
          rows={lines.length + 1}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          value={yaml}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </section>
  );
}

function History({ live }: { live: PolicyView }) {
  const { data: versions } = useSuspenseQuery(queries.policyVersions);
  if (!versions.length) return null;
  const rows = [...versions, { version: 0, note: "", publishedBy: null, publishedAt: null }];
  return (
    <section className="card overflow-hidden" aria-labelledby="rules-history">
      <h2 id="rules-history" className="border-b border-(--line) px-4 py-3">
        Versions
      </h2>
      <ul>
        {rows.map((v) => (
          <li key={v.version} className="border-b border-(--line) last:border-0">
            <Link to="/release-rules/versions/$id" params={{ id: String(v.version) }} className="finding-row">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">
                  {v.version ? `Version ${v.version}` : "The rules that Palouse comes with"}
                  {v.version === live.version && ", live"}
                </span>
                {v.note && <span className="[overflow-wrap:anywhere]">{v.note}</span>}
                {v.publishedAt && <span className="small muted">{published(v)}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RulesVersion() {
  const { id } = useParams({ from: "/shell/release-rules/versions/$id" });
  const { org } = useMe();
  const navigate = useNavigate();
  const { data: live } = useSuspenseQuery(queries.policy);
  const { data: v } = useSuspenseQuery(queries.policyVersion(id));
  const isLive = v.version === live.version;
  const back = () => {
    keepDraft(org.id, { yaml: v.yaml, basedOn: live.version });
    void navigate({ to: "/release-rules" });
  };
  return (
    <>
      <PageHeader
        back={<Back to="/release-rules">Release rules</Back>}
        title={v.version ? `Version ${v.version}` : "The rules that Palouse comes with"}
        sub={[published(v), isLive ? "These rules are live." : ""].filter(Boolean).join(" ")}
      >
        {org.role === "admin" && !isLive && v.yaml !== live.yaml && (
          <button type="button" className="btn" onClick={back}>
            {readDraft(org.id) ? "Replace my draft with this" : "Go back to this version"}
          </button>
        )}
      </PageHeader>
      {v.note && <p className="card max-w-[70ch] p-5 [overflow-wrap:anywhere]">{v.note}</p>}
      {!isLive && (
        <Diff
          from={live.yaml}
          to={v.yaml}
          title="Compared with the live rules"
          about={`What going back would change in ${nameOf(live.version)}.`}
        />
      )}
      <Words words={v.words} />
    </>
  );
}
