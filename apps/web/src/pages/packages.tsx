import { type App, GAP_LABEL, type PackageSearch, type UncheckedApp } from "@palouse/schemas";
import { Alert, TextField } from "@palouse/ui";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, queries } from "../api.ts";
import { formatDay, plural } from "../format.ts";
import { Back, PageHeader } from "../layout.tsx";

const ECOSYSTEMS: Record<string, string> = {
  npm: "npm",
  pypi: "Python",
  golang: "Go",
  cargo: "Rust",
  gem: "Ruby",
  composer: "PHP",
  maven: "Java",
  nuget: ".NET",
};
const WHY: Record<UncheckedApp["why"], string> = {
  none: "No list yet. Scan it to get one.",
  old: "The last scan couldn't list its packages, so this used an older list.",
  partial: "Some of its packages aren't listed.",
};

/** For when a new flaw is announced: which apps use this package? */
export function Packages() {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("");
  const [asked, setAsked] = useState<{ name: string; version: string } | null>(null);
  const { data, error, isFetching } = useQuery({
    ...queries.packages(asked?.name ?? "", asked?.version ?? ""),
    enabled: !!asked,
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader
        back={<Back to="/findings">Findings</Back>}
        title="Packages"
        sub="Find every app that uses a package, such as when a new flaw is announced."
      />
      <form
        className="card flex flex-wrap items-end gap-3 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setAsked({ name: name.trim(), version: version.trim() });
        }}
      >
        <div className="min-w-0 flex-[2_1_220px]">
          <TextField
            label="Package"
            placeholder="lodash"
            required
            minLength={2}
            maxLength={200}
            autoCapitalize="none"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="min-w-0 flex-[1_1_180px]">
          <TextField
            label="Versions (optional)"
            placeholder="<4.17.21"
            maxLength={100}
            autoCapitalize="none"
            spellCheck={false}
            value={version}
            onChange={(e) => setVersion(e.target.value)}
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={isFetching}>
          Search
        </button>
      </form>
      {error && <Alert>{error.message}</Alert>}
      {asked && data && !error && <Results data={data} />}
    </>
  );
}

function Results({ data: { results, more, unchecked } }: { data: PackageSearch }) {
  const apps = new Set(results.map((r) => r.app.id)).size;
  return (
    <>
      <p role="status" className="px-1">
        {results.length ? `${plural(apps, "app uses it", "apps use it")}.` : "No listed app uses it."}
        {more && " There are too many to show them all, so use the full name."}
        {unchecked.length > 0 && ` ${plural(unchecked.length, "app", "apps")} couldn't be fully checked.`}
      </p>
      {results.length > 0 && (
        <section className="card overflow-hidden" aria-label="Apps that use it">
          <ul>
            {results.map((r) => (
              <li
                key={[r.app.id, r.ecosystem, r.name, r.version, r.path].join("\n")}
                className="border-b border-(--line) last:border-0"
              >
                <Link to="/apps/$id" params={{ id: r.app.id }} className="finding-row">
                  <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
                    <span className="font-semibold">{r.app.name}</span>
                    <span>
                      {r.name} {r.version}
                    </span>
                    <span className="small muted">
                      {[
                        ECOSYSTEMS[r.ecosystem] ?? r.ecosystem,
                        r.path,
                        r.direct === false && "comes with another package",
                        r.dev && "development only",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    {r.unsure && (
                      <span className="small">Palouse can't compare this version, so check it yourself.</span>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {unchecked.length > 0 && (
        <details className="card px-5 py-2">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">
            {plural(unchecked.length, "app", "apps")} not fully checked
          </summary>
          <ul className="flex flex-col gap-1 pb-3">
            {unchecked.map((a) => (
              <li key={a.id}>
                <Link to="/apps/$id" params={{ id: a.id }} className="flex min-h-11 flex-col justify-center">
                  {a.name}
                  <span className="small muted">
                    {WHY[a.why]}
                    {a.why === "old" && a.listedAt && ` It's from ${formatDay(a.listedAt)}.`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** What an app is built from, on its own page. */
export function AppPackages({ app }: { app: App }) {
  const at = `${app.updatedAt} ${app.lastScan?.finishedAt}`;
  const { data, error } = useQuery({ ...queries.appPackages(app.id, at), placeholderData: keepPreviousData });
  const save = useMutation({ mutationFn: () => api.downloadPackages(app.id) });
  // Before the first scan there's nothing to say.
  if (error || data === undefined || (!data && !app.lastScan?.finishedAt)) return null;
  return (
    <section className="card flex flex-col gap-2.5 p-5" aria-labelledby="app-packages">
      <h2 id="app-packages">Packages</h2>
      {data ? (
        <>
          <p>
            {data.cut ? "More than " : ""}
            {plural(data.total, "package", "packages")}
            {data.dev > 0 && `, ${data.dev} only for development`}.
          </p>
          <p className="small muted">
            {data.isLatest
              ? `Listed ${formatDay(data.listedAt)}.`
              : `The last scan couldn't list them, so this is from ${formatDay(data.listedAt)}.`}
          </p>
          {data.missing.length > 0 && (
            <details className="small">
              <summary className="min-h-11 cursor-pointer py-2">
                Not complete: {plural(data.missing.length, "file", "files")}
              </summary>
              <ul className="flex flex-col gap-1.5 [overflow-wrap:anywhere]">
                {data.missing.map((m) => (
                  <li key={m.path}>
                    {m.path} {GAP_LABEL[m.why]}.
                  </li>
                ))}
              </ul>
            </details>
          )}
          {save.error && <Alert>{save.error.message}</Alert>}
          <button type="button" className="btn self-start" disabled={save.isPending} onClick={() => save.mutate()}>
            Download as CycloneDX
          </button>
          <p className="small muted">A standard list for security tools. Palouse doesn't check licenses.</p>
        </>
      ) : (
        <p>There's no list yet. Scan the app again to get one.</p>
      )}
    </section>
  );
}
