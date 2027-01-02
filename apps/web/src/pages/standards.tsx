import { checkText, requiredTooLong, type Standard, standardText } from "@palouse/schemas";
import { Alert, Icon } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { queries } from "../api.ts";
import { plural } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";
import { SuggestionList } from "./standard.tsx";

/** Text for a coding agent's instructions, such as CLAUDE.md or AGENTS.md. */
const forAgents = (organization: string, standards: Standard[]) =>
  [
    `# How apps are built at ${organization}`,
    "",
    "Follow these policies in everything you build or change. If one doesn't fit, say so and ask before you go another way.",
    ...standards.flatMap((s) => ["", standardText(s)]),
    "",
  ].join("\n");

function useCopy() {
  const { org } = useMe();
  const { data = [] } = useQuery(queries.standards);
  return useMutation({ mutationFn: () => navigator.clipboard.writeText(forAgents(org.name, data)) });
}

/** For pages other than this one. Shows nothing when there are no policies. */
export function CopyPolicies() {
  const { data = [] } = useQuery(queries.standards);
  const copy = useCopy();
  if (!data.length) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => copy.mutate()}>
        Copy policies for a coding agent
      </button>
      {copy.isSuccess && <span role="status">Copied {plural(data.length, "policy", "policies")}.</span>}
      {copy.error && <Alert>Couldn't copy. Let this site use your clipboard, then try again.</Alert>}
    </>
  );
}

const OTHER = "Other";
/** By topic, in the order of the alphabet, with the ones that have none at the end. */
function byTopic(standards: Standard[]): [topic: string, list: Standard[]][] {
  const groups = new Map<string, [string, Standard[]]>();
  for (const s of standards) {
    const topic = s.topic || OTHER;
    const key = topic.toLowerCase();
    const group = groups.get(key) ?? [topic, []];
    group[1].push(s);
    groups.set(key, group);
  }
  return [...groups.values()].sort(([a], [b]) => (a === OTHER ? 1 : b === OTHER ? -1 : a.localeCompare(b)));
}

const finds = (s: Standard, words: string) =>
  [
    s.title,
    s.topic,
    s.guidance,
    ...s.checks.map(checkText),
    ...[...s.use, ...s.avoid].flatMap((x) => [x.name, x.package, x.note]),
  ].some((t) => t.toLowerCase().includes(words));

export function Standards() {
  const { org } = useMe();
  const { data: standards } = useSuspenseQuery(queries.standards);
  const { data: suggestions } = useSuspenseQuery(queries.proposals);
  const { data: results = [] } = useQuery(queries.standardResults);
  const [search, setSearch] = useState("");
  const isAdmin = org.role === "admin";
  const breaks = (s: Standard) => results.filter((r) => r.standardId === s.id && r.findings > 0).length;
  const copy = useCopy();
  const tooLong = isAdmin && requiredTooLong(standards);
  const words = search.trim().toLowerCase();
  const found = words ? standards.filter((s) => finds(s, words)) : standards;
  return (
    <>
      <PageHeader title="Policies" sub="How apps get built here, for people and their coding agents.">
        {standards.length > 0 && (
          <button type="button" className="btn" onClick={() => copy.mutate()}>
            Copy for a coding agent
          </button>
        )}
        <Link to="/policies/new" className={isAdmin ? "btn btn-primary" : "btn"}>
          <Icon name="plus" />
          {isAdmin ? "Add policy" : "Suggest a policy"}
        </Link>
      </PageHeader>
      <div className="px-1">
        <p className="max-w-[70ch]">
          These say how to build. The release rules decide whether an app can be released, and they can count the
          policies that Palouse checks.
        </p>
        <Link to="/release-rules" className="inline-flex min-h-6 items-center">
          See the release rules
        </Link>
      </div>
      {tooLong && <Alert>{tooLong}</Alert>}
      {copy.isSuccess && (
        <p role="status" className="px-1">
          Copied {plural(standards.length, "policy", "policies")}. Paste them into your project's CLAUDE.md, AGENTS.md
          or the instructions of the tool you build with.
        </p>
      )}
      {copy.error && <Alert>Couldn't copy. Let this site use your clipboard, then try again.</Alert>}
      <SuggestionList
        title={isAdmin ? "Suggestions waiting for you" : "Your suggestions"}
        suggestions={isAdmin ? suggestions.filter((s) => s.state === "waiting") : suggestions}
      />
      {standards.length > 0 && (
        <input
          type="search"
          className="input max-w-[360px]"
          aria-label="Search policies"
          placeholder="Search policies"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {standards.length === 0 ? (
        <p className="card p-5">
          {isAdmin
            ? "No policies yet. Add one for something you keep telling people or their coding agents."
            : "No policies yet. Suggest one, and an admin can publish it."}
        </p>
      ) : (
        <p className="sr-only" role="status">
          {words && `${plural(found.length, "policy", "policies")} found`}
        </p>
      )}
      {words && !found.length && <p className="card p-5">No policy has "{search.trim()}" in it.</p>}
      {byTopic(found).map(([topic, list]) => (
        <section key={topic} className="flex flex-col gap-2">
          <h2 className="px-1 [overflow-wrap:anywhere]">{topic}</h2>
          <ul className="card overflow-hidden" aria-label={topic}>
            {list.map((s) => (
              <li key={s.id} className="border-b border-(--line) last:border-0">
                <Link to="/policies/$id" params={{ id: s.id }} className="finding-row flex-wrap">
                  <span className="flex min-w-0 flex-[1_1_220px] flex-col">
                    <span className="font-semibold [overflow-wrap:anywhere]">{s.title}</span>
                    <span className="line-clamp-2 [overflow-wrap:anywhere]">{s.guidance}</span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {s.required && <span className="pill pill-ok">Required</span>}
                    {breaks(s) > 0 && (
                      <span className="pill pill-medium">
                        {plural(breaks(s), "app")} {breaks(s) === 1 ? "breaks" : "break"} it
                      </span>
                    )}
                    <span className={`pill ${s.checks.length ? "pill-ok" : "pill-muted"}`}>
                      {s.checks.length ? "Checked" : "Guidance"}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="small muted px-1">
        Every scan looks for what breaks the ones marked Checked. Guidance is there to be read and followed.
        {!isAdmin && " Anyone can suggest a change, and an admin publishes it."}
      </p>
    </>
  );
}
