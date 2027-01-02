import {
  type App,
  type CheckResult,
  type FindingDetail as Detail,
  type Finding,
  type FindingCategory,
  type FindingReview,
  failText,
  outsideLabel,
  type Priority,
  packageAdvice,
  passLabel,
  type RuledOutDecision,
  type Scan,
  type ScanKind,
  type ScanReview,
  type ScanStatus,
  type ScanStep,
  type ScanSummary,
  SEVERITIES,
  type SeverityCounts,
  toolLabel,
} from "@palouse/schemas";
import { Alert, Icon, type IconName, Severity, Status } from "@palouse/ui";
import { keepPreviousData, useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { formatMoment, plural } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { AskApproval } from "./approvals.tsx";
import { Waivers } from "./waivers.tsx";

const CATEGORY: Record<FindingCategory, string> = {
  secrets: "Secret in the code",
  dependencies: "Package with a known flaw",
  code: "Unsafe code",
  config: "Unsafe setting",
  standards: "Breaks a policy",
};
const CONFIDENCE = { high: "High", medium: "Medium", low: "Low, so check it first" };
/** Whether it can affect the app that people use, in words. */
const REACH = { live: "May affect the live app", dev: "Build and test only", unknown: "Not known" } as const;
/** Found on the live site, and not in the code. */
const isLive = (f: Finding) => /^https?:\/\//.test(f.path);
function reachText(f: Finding) {
  const { reach, category, package: pack } = f;
  if (isLive(f)) return "Yes. Palouse found it on the live site, where any visitor can see it.";
  if (category === "secrets") return "Yes. Anyone who can see the code can use it, wherever it is.";
  if (reach === "live") {
    return pack
      ? "It may. The app uses this package when it runs. Palouse can't tell if it uses the part with the flaw."
      : "It may. It's in the app's own code, not in a test.";
  }
  if (reach === "dev") {
    return pack
      ? "Probably not. Only tools that build or test the app bring this in. It can still put whoever runs them at risk."
      : "Probably not. It's in a test, not in the app itself.";
  }
  return pack
    ? "Palouse can't tell, so treat it as if it does. It can tell for packages listed in a package-lock.json, after a new scan."
    : "Palouse can't tell until the next scan, so treat it as if it does.";
}

const PRIORITY: Record<Priority, string> = { now: "Fix now", soon: "Fix soon", routine: "Routine update" };
/** How sure the AI review is. Palouse never runs the code, so it never says "confirmed". */
const STATUS = {
  likely: "Likely. The path through the code was followed, but nobody has run it.",
  unverified: "Unverified. Not every step could be followed, so check it first.",
} as const;

const FILTERS = {
  open: "Open",
  ruled_out: "Ruled out",
  waived: "Accepted for now",
  false_positive: "Not a problem",
  resolved: "Fixed",
  cleared: "Cleared",
} as const;

export const countsText = (counts: SeverityCounts) =>
  SEVERITIES.filter((s) => counts[s])
    .map((s) => `${counts[s]} ${s}`)
    .join(", ");

export function Findings() {
  const [state, setState] = useState<keyof typeof FILTERS>("open");
  const [search, setSearch] = useState("");
  const { data: apps } = useSuspenseQuery(queries.apps);
  const { data, error } = useQuery({ ...queries.findings(state), placeholderData: keepPreviousData });
  const wanted = search.trim().toLowerCase();
  const shown = data?.findings.filter((f) =>
    [f.title, f.app.name, f.path, f.package?.name, f.severity, CATEGORY[f.category]]
      .join(" ")
      .toLowerCase()
      .includes(wanted),
  );
  const mine = apps.filter((a) => a.canEdit && a.status !== "retired");
  const unscanned = mine.filter((a) => a.status === "not_scanned").length;
  const open = mine.reduce((sum, a) => sum + SEVERITIES.reduce((n, s) => n + (a.openFindings?.[s] ?? 0), 0), 0);
  return (
    <>
      <PageHeader
        title="Findings"
        sub={[
          open ? `${open} open.` : "Nothing open.",
          unscanned && `${plural(unscanned, "app hasn't", "apps haven't")} been scanned.`,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <Link to="/packages" className="btn">
          Search packages
        </Link>
      </PageHeader>
      <div className="flex flex-wrap items-center gap-2">
        <fieldset className="choices" aria-label="Show">
          {(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).map((key) => (
            <button key={key} type="button" aria-pressed={state === key} onClick={() => setState(key)}>
              {FILTERS[key]}
            </button>
          ))}
        </fieldset>
        <input
          type="search"
          aria-label="Search findings"
          placeholder="Search findings, apps, packages"
          className="input list-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {error && <Alert>{error.message}</Alert>}
      {data?.more && <p className="px-1">Showing the 1,000 most serious. Open an app to see all of its findings.</p>}
      {shown &&
        (shown.length ? (
          <section className="card overflow-hidden" aria-label={`${FILTERS[state]} findings`}>
            {state === "open" ? <ByReach findings={shown} showApp /> : <FindingList findings={shown} showApp />}
          </section>
        ) : (
          <p className="card p-5">
            {wanted
              ? "No findings match that search."
              : state === "ruled_out"
                ? "Nothing ruled out. When the AI review finds code that makes a finding harmless, it moves here with the reason."
                : state === "waived"
                  ? "Nothing accepted. When a reviewer accepts a problem for a while, it waits here until the time is over."
                  : state === "false_positive"
                    ? "Nothing here. When a reviewer agrees that a finding isn't a problem, it moves here with the reason."
                    : state === "resolved"
                      ? "Nothing fixed yet. When a scan stops finding a problem, it moves here."
                      : state === "cleared"
                        ? "Nothing cleared. When an app's web address is removed, its owner can clear what was found there. What the code suggests about security headers is cleared once the live address was checked."
                        : unscanned
                          ? "Nothing open. Scan your other apps to check them too."
                          : "Nothing open."}
          </p>
        ))}
    </>
  );
}

/** Flaws in one package are fixed by one update, so they're shown together. */
function grouped(findings: Finding[]) {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const key = f.package ? [f.app.id, f.path, f.package.name, f.package.version].join("\n") : f.id;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups];
}

/** What may affect the live app comes first. The rest waits below it, still in view and still counted. */
function ByReach({ findings, showApp = false }: { findings: Finding[]; showApp?: boolean }) {
  const [first, later] = [findings.filter((f) => f.reach !== "dev"), findings.filter((f) => f.reach === "dev")];
  const unsure = first.filter((f) => f.reach === null).length;
  return (
    <>
      <ReachHeading title={REACH.live} count={first.length}>
        {!first.length
          ? "Nothing here. That doesn't mean the app is safe, only that no scanner found a problem in what it runs."
          : unsure
            ? `Fix these first. Palouse can't tell for ${unsure === first.length ? "any of them" : `${unsure} of them`} yet, so they count as if they do.`
            : "Fix these first."}
      </ReachHeading>
      <FindingList findings={first} showApp={showApp} />
      {later.length > 0 && (
        <>
          <ReachHeading title={REACH.dev} count={later.length}>
            People who use the app don't run this code. Fix it when you next update your tools.
          </ReachHeading>
          <FindingList findings={later} showApp={showApp} />
        </>
      )}
    </>
  );
}
const ReachHeading = ({ title, count, children }: { title: string; count: number; children: ReactNode }) => (
  <div className="border-b border-(--line) bg-(--sunken) px-4 py-2.5 not-first:border-t">
    <h3 className="font-semibold">
      {title} <span className="muted font-normal tabular-nums">{count}</span>
    </h3>
    <p className="small muted">{children}</p>
  </div>
);

export function FindingList({ findings, showApp }: { findings: Finding[]; showApp?: boolean }) {
  return (
    <ul>
      {grouped(findings).map(([key, all]) => {
        const [first] = all as [Finding];
        const place = [
          showApp && first.app.name,
          first.path && `${first.path}${first.line ? `:${first.line}` : ""}`,
          first.outside && `from ${outsideLabel(first.outside)}`,
        ];
        const where = <span className="small muted [overflow-wrap:anywhere]">{place.filter(Boolean).join(", ")}</span>;
        return (
          <li key={key} className="border-b border-(--line) last:border-0">
            {first.package ? (
              <details>
                <summary className="finding-row">
                  <Severity level={first.severity} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold [overflow-wrap:anywhere]">
                      {first.package.name} {first.package.version} has {plural(all.length, "known flaw")}
                    </span>
                    <span>
                      {first.priority && `${PRIORITY[first.priority]}. `}
                      {advice(all)}
                    </span>
                    {where}
                  </span>
                </summary>
                <ul className="flex flex-col gap-1 border-t border-(--line) bg-(--sunken) px-4 py-2">
                  {all.map((f) => (
                    <li key={f.id}>
                      <Link to="/findings/$id" params={{ id: f.id }} className="flex min-h-11 items-center gap-3 py-1">
                        <Severity level={f.severity} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{f.title}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <Link to="/findings/$id" params={{ id: first.id }} className="finding-row">
                <Severity level={first.severity} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold [overflow-wrap:anywhere]">{first.title}</span>
                  {first.undecided && <span>Waiting for a reviewer to agree</span>}
                  {first.priority && first.state === "open" && <span>{PRIORITY[first.priority]}</span>}
                  {where}
                </span>
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
const advice = (all: Finding[]) =>
  all[0]?.package
    ? packageAdvice(
        all[0].package,
        all.map((f) => f.package?.fixedIn ?? null),
      )
    : "";

export function FindingDetail() {
  const { id } = useParams({ from: "/shell/findings/$id" });
  const { data: f } = useSuspenseQuery(queries.finding(id));
  const place = `${f.path}${f.line ? `:${f.line}` : ""}`;
  return (
    <>
      <PageHeader
        back={
          <Back to="/apps/$id" params={{ id: f.app.id }}>
            {f.app.name}
          </Back>
        }
        title={f.title}
        sub={CATEGORY[f.category]}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3 p-5">
            <div className="flex flex-wrap items-center gap-3">
              <h2>{f.state === "false_positive" ? "What was found" : "What to do"}</h2>
              <Severity level={f.severity} />
              {f.state === "resolved" &&
                (f.events[0]?.type === "policy_changed" ? (
                  <State icon="none" tone="muted" label="Not checked for anymore" />
                ) : (
                  <State icon="ok" tone="ok" label="Fixed" />
                ))}
              {f.state === "cleared" && <State icon="none" tone="muted" label="Cleared" />}
              {f.state === "ruled_out" && <State icon="none" tone="muted" label="Ruled out" />}
              {f.state === "waived" && <State icon="wait" tone="muted" label="Accepted for now" />}
              {f.state === "false_positive" && <State icon="none" tone="muted" label="Not a problem" />}
              {f.state === "open" && f.review && <strong>{PRIORITY[f.review.priority]}</strong>}
            </div>
            {f.review?.ruledOut ? (
              <RuledOut finding={f} why={f.review.ruledOut} />
            ) : (
              <>
                {f.review && <p className="max-w-[70ch] [overflow-wrap:anywhere]">{f.review.priorityReason}</p>}
                <p className="max-w-[70ch] whitespace-pre-line [overflow-wrap:anywhere]">
                  {f.review?.fix ?? f.message}
                </p>
              </>
            )}
            {f.link && (
              <a href={f.link} target="_blank" rel="noreferrer" className="self-start">
                Read more about this
              </a>
            )}
            {f.standard && f.standard.live !== null && (
              <Link
                to="/policies/$id/versions/$version"
                params={{ id: f.standard.id, version: String(f.standard.version) }}
                className="inline-flex min-h-6 items-center self-start"
              >
                Read the policy
              </Link>
            )}
            {f.state === "open" && <CopyPrompt appId={f.app.id} findingId={f.id} />}
          </section>
          <Waivers finding={f} />
          {f.review && !f.review.ruledOut && <Reasoning review={f.review} />}
          {f.snippet && (
            <section className="card overflow-hidden">
              <h2 className="px-4 py-3 font-mono text-[13px] [overflow-wrap:anywhere]">{place}</h2>
              <Code snippet={f.snippet} line={f.line} />
            </section>
          )}
        </div>
        <aside className="flex flex-col gap-4">
          <section className="card flex flex-col gap-3.5 p-5">
            <h2>Details</h2>
            <dl className="facts">
              <dt>Where</dt>
              <dd>
                {f.sourceUrl ? (
                  <a href={f.sourceUrl} target="_blank" rel="noreferrer">
                    {place}
                  </a>
                ) : (
                  place
                )}
              </dd>
              {f.package && (
                <>
                  <dt>Package</dt>
                  <dd>
                    {f.package.name} {f.package.version}
                  </dd>
                  {f.package.via && (
                    <>
                      <dt>Comes from</dt>
                      <dd>{f.package.via.join(", ") || "Your app asks for it directly"}</dd>
                    </>
                  )}
                  <dt>Fixed in</dt>
                  <dd>{f.package.fixedIn ?? "No fix yet"}</dd>
                  <dt>Also called</dt>
                  <dd>{f.package.ids.join(", ")}</dd>
                </>
              )}
              {f.standard ? (
                <>
                  <dt>Policy</dt>
                  <dd className="[overflow-wrap:anywhere]">
                    {f.standard.title}, version {f.standard.version}
                    {f.standard.live === null
                      ? ". It was deleted since"
                      : f.standard.live !== f.standard.version && `. Version ${f.standard.live} is live now`}
                  </dd>
                </>
              ) : (
                <>
                  <dt>Affects the live app</dt>
                  <dd>{reachText(f)}</dd>
                </>
              )}
              {f.review?.usage && (
                <>
                  <dt>Imported by your code</dt>
                  <dd>{known(f.review.usage.imported)}</dd>
                  <dt>Uses the part with the flaw</dt>
                  <dd>{known(f.review.usage.used)}</dd>
                </>
              )}
              {f.review?.status ? (
                <>
                  <dt>Status</dt>
                  <dd>{STATUS[f.review.status]}</dd>
                </>
              ) : (
                <>
                  <dt>Confidence</dt>
                  <dd>{CONFIDENCE[f.confidence]}</dd>
                </>
              )}
              <dt>Found by</dt>
              <dd>
                {f.tools.map(toolLabel).join(", ")}
                {f.outside && ", your own scanner"}
              </dd>
              <dt>Rule</dt>
              <dd className="font-mono text-[13px]">{f.ruleId}</dd>
              <dt>First seen</dt>
              <dd>{formatMoment(f.firstSeenAt)}</dd>
              <dt>Last seen</dt>
              <dd>{formatMoment(f.lastSeenAt)}</dd>
            </dl>
          </section>
          <section className="card flex flex-col gap-2.5 p-5">
            <h2>History</h2>
            <ol className="flex flex-col gap-2.5">
              {f.events.map((e) => (
                <li key={`${e.at}${e.type}`}>
                  <Link to="/scans/$id" params={{ id: e.scanId }}>
                    {
                      {
                        opened: "Found",
                        resolved: "Fixed",
                        reopened: "Came back",
                        ruled_out: "Ruled out",
                        cleared: "Cleared",
                        policy_changed: "The policy was changed or removed, or isn't for this app anymore",
                        agreed: "A reviewer agreed that it's not a problem",
                        rejected: "A reviewer kept it open",
                      }[e.type]
                    }
                  </Link>
                  <div className="small muted">
                    {formatMoment(e.at)}
                    {e.commit && `, commit ${e.commit.slice(0, 7)}`}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </>
  );
}

/** Why the AI review thinks it's harmless, and what a reviewer says about that. */
function RuledOut({ finding: f, why }: { finding: Detail; why: NonNullable<FindingReview["ruledOut"]> }) {
  const decide = useMutation({
    mutationFn: (decision: RuledOutDecision) => api.decideRuledOut(f.id, decision),
    // It changes the lists of findings and what the release rules say about the app.
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const answer = f.decision?.answer;
  return (
    <>
      <p className="max-w-[70ch] [overflow-wrap:anywhere]">
        {answer === "agreed"
          ? "Nothing."
          : answer === "rejected"
            ? `Fix this. ${f.decision?.by} disagreed with the AI review, which said:`
            : "The AI review says that this isn't a problem:"}{" "}
        {why.reason}
      </p>
      <p className="small muted [overflow-wrap:anywhere]">
        It found this in {why.path}:{why.line}.{" "}
        {f.decision
          ? `${f.decision.by} ${answer === "agreed" ? "agreed" : "kept it open"} on ${formatMoment(f.decision.at)}.`
          : "If it would block a release, it still does until a reviewer agrees."}
      </p>
      {f.canDecide && (
        <div className="flex flex-wrap gap-2">
          {answer !== "agreed" && (
            <button type="button" className="btn" disabled={decide.isPending} onClick={() => decide.mutate("agreed")}>
              It's not a problem
            </button>
          )}
          {answer !== "rejected" && (
            <button type="button" className="btn" disabled={decide.isPending} onClick={() => decide.mutate("rejected")}>
              {answer ? "Open it again" : "Keep it open"}
            </button>
          )}
        </div>
      )}
      {decide.error && <Alert>{decide.error.message}</Alert>}
    </>
  );
}

const known = (value: boolean | null) => (value === null ? "Not known" : value ? "Yes" : "No");

/** Who could use a problem and how, from the AI review. */
function Reasoning({ review: r }: { review: FindingReview }) {
  if (!r.who && !r.trace.length && !r.test) return null;
  return (
    <section className="card flex flex-col gap-4 p-5">
      <h2>How it could be used</h2>
      <dl className="facts">
        {(
          [
            ["Who", r.who],
            ["What they need first", r.needs],
            ["What they'd get", r.gets],
          ] as const
        ).map(
          ([label, text]) =>
            text && (
              <Fragment key={label}>
                <dt>{label}</dt>
                <dd>{text}</dd>
              </Fragment>
            ),
        )}
      </dl>
      {r.trace.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">Path through the code</h3>
          <ol className="flex list-decimal flex-col gap-2 pl-5">
            {r.trace.map((t, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the steps never change place
              <li key={i} className="[overflow-wrap:anywhere]">
                {t.note}
                <span className="small muted block font-mono">
                  {t.path}:{t.line}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {r.test && (
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">Test to add</h3>
          <p className="max-w-[70ch] whitespace-pre-line [overflow-wrap:anywhere]">{r.test}</p>
        </div>
      )}
      <p className="small muted">Written by the AI review. Check it before you act on it.</p>
    </section>
  );
}

function Code({ snippet, line }: { snippet: { startLine: number; text: string }; line: number | null }) {
  const lines = snippet.text.split("\n").map((text, i) => ({ text, n: snippet.startLine + i }));
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways, so the keyboard has to reach it
    <section className="code" aria-label="Code" tabIndex={0}>
      <pre>
        {lines.map(({ text, n }) => (
          <span key={n} className={n === line ? "code-line code-hit" : "code-line"}>
            <span className="code-number" aria-hidden="true">
              {n}
            </span>
            {text || " "}
            {"\n"}
          </span>
        ))}
      </pre>
    </section>
  );
}

const State = ({ icon, tone, label }: { icon: IconName; tone: string; label: string }) => (
  <span className={`pill pill-${tone}`}>
    <Icon name={icon} size={14} />
    {label}
  </span>
);
const SCAN: Record<ScanStatus, [icon: IconName, tone: string, label: string]> = {
  queued: ["wait", "muted", "Waiting"],
  running: ["wait", "muted", "Scanning"],
  done: ["ok", "ok", "Finished"],
  failed: ["warn", "critical", "Failed"],
};
export function ScanState({ status, kind = "code" }: { status: ScanStatus; kind?: ScanKind }) {
  const [icon, tone, label] = SCAN[status];
  return <State icon={icon} tone={tone} label={kind === "url" && status === "running" ? "Checking" : label} />;
}

const STEPS: { label: string; is: ScanStep[] }[] = [
  { label: "Get a scanner ready", is: ["preparing", "updating"] },
  { label: "Read the code", is: ["reading"] },
  { label: "Check the code and its packages", is: ["checking"] },
  { label: "AI review", is: ["reviewing"] },
  { label: "Save the findings", is: ["saving"] },
];
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1_000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** How far a scan is. The steps don't take equally long, so it doesn't guess at a percentage. */
function Progress({ scan }: { scan: ScanSummary }) {
  const { org } = useMe();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  if (scan.status === "queued") return <p>Waiting for another scan to finish. This one starts by itself.</p>;
  const reviewed = org.aiReview && (scan.trigger === "manual" || (scan.trigger === "push" && org.aiReviewPushes));
  const steps = STEPS.filter((s) => reviewed || scan.step === "reviewing" || !s.is.includes("reviewing"));
  const current = steps.findIndex((s) => scan.step && s.is.includes(scan.step));
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-col gap-1.5" aria-label="Scan progress">
        {steps.map(({ label }, i) => (
          <li
            key={label}
            aria-current={i === current ? "step" : undefined}
            className={`flex gap-2 ${i === current ? "font-semibold" : "muted"}`}
          >
            <span className={`pt-0.5 ${i < current ? "text-(--ok)" : ""}`}>
              <Icon name={i < current ? "ok" : i === current ? "wait" : "none"} />
            </span>
            <span>
              {label}
              {i < current && <span className="sr-only">, done</span>}
              {i === current && scan.step === "updating" && (
                <span className="small block font-normal">
                  Downloading today's lists of known flaws. This happens about once a day and takes about 3 minutes.
                </span>
              )}
            </span>
          </li>
        ))}
      </ol>
      {scan.startedAt && (
        // Not read out, because it changes every second.
        <p className="small muted tabular-nums" aria-live="off">
          {clock(now - Date.parse(scan.startedAt))} so far
        </p>
      )}
    </div>
  );
}

const showNewScan = () =>
  Promise.all(["apps", "scans", "notifications"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
export const useScan = (id: string) => useMutation({ mutationFn: () => api.scan(id), onSuccess: showNewScan });

export const isActive = (s: ScanSummary | null | undefined) => s?.status === "queued" || s?.status === "running";
/** What a visitor gets from the live app. Kept apart from the release status, which is about the code. */
export function AddressCheck({ app }: { app: App }) {
  const check = useMutation({ mutationFn: () => api.checkAddress(app.id), onSuccess: showNewScan });
  const last = app.lastCheck;
  const active = isActive(last);
  const host = app.deployedUrl && new URL(app.deployedUrl).host;
  const text = !last
    ? `Palouse can open ${host} like a visitor would, and look for exposed keys and missing protections. After the first check, it looks again every week.`
    : active
      ? `Palouse is checking ${host} now. It usually takes less than a minute, and you can leave this page.`
      : (last.error ??
        (last.counts?.opened || last.counts?.resolved
          ? `${last.counts.opened} new and ${last.counts.resolved} fixed. Anything still open is in the list below.`
          : "Nothing new. Anything still open is in the list below."));
  return (
    <section className="card flex flex-col gap-3 p-5" aria-live="polite" aria-labelledby="live-address">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="live-address">Live address</h2>
        {last && <ScanState status={last.status} kind="url" />}
      </div>
      <p className="max-w-[70ch] [overflow-wrap:anywhere]">{text}</p>
      {last && !active && <Notes notes={last.notes} />}
      {last?.finishedAt && <p className="small muted">Last checked {formatMoment(last.finishedAt)}</p>}
      {check.error && <Alert>{check.error.message}</Alert>}
      <button
        type="button"
        className="btn self-start"
        disabled={check.isPending || active}
        onClick={() => check.mutate()}
      >
        {active ? "Checking" : last ? "Check again" : "Check address"}
      </button>
    </section>
  );
}

/** Nothing can check these again, so a person decides what happens to them. */
export function AddressRemoved({ app, left }: { app: App; left: { count: number; keys: number } }) {
  const [asking, setAsking] = useState(false);
  const clear = useMutation({
    mutationFn: () => api.clearLeftFindings(app.id),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const them = left.count === 1 ? "it" : "them";
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="address-removed">
      <h2 id="address-removed">Web address removed</h2>
      <Notes
        notes={[
          `Palouse can't check this app's live site again, because its address was removed. ${plural(left.count, "finding")} from that site ${left.count === 1 ? "is" : "are"} still open.`,
        ]}
      />
      {left.keys > 0 && (
        <p className="max-w-[70ch]">
          <strong>{plural(left.keys, "exposed key")}</strong> may still work, even with the site gone. Make sure someone
          has replaced {left.keys === 1 ? "it" : "them"} first.
        </p>
      )}
      {asking && (
        <p className="max-w-[70ch]" role="status">
          Clear {them}? {left.count === 1 ? "It moves" : "They move"} to Cleared, not Fixed, and the activity log shows
          that you did it.
        </p>
      )}
      {clear.error && <Alert>{clear.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {asking ? (
          <>
            {/* Where "Clear" was, so a double click changes nothing. */}
            <button key="keep" type="button" className="btn" onClick={() => setAsking(false)}>
              Keep {them}
            </button>
            <button
              key="yes"
              type="button"
              className="btn danger"
              disabled={clear.isPending}
              onClick={() => clear.mutate()}
            >
              Yes, clear {them}
            </button>
          </>
        ) : (
          <>
            <button key="clear" type="button" className="btn" onClick={() => setAsking(true)}>
              Clear {plural(left.count, "finding")}
            </button>
            <Link to="/apps/$id/edit" params={{ id: app.id }} className="btn">
              Add an address
            </Link>
          </>
        )}
      </div>
    </section>
  );
}

/** Copies what to fix, written for a coding agent. Where it goes from there is up to the person. */
function CopyPrompt({
  appId,
  findingId,
  what = "For a coding agent, like Claude Code, Codex or Cursor.",
  end,
  children,
}: {
  appId: string;
  findingId?: string;
  what?: string;
  end?: boolean;
  /** Another button to go beside it. */
  children?: ReactNode;
}) {
  const copy = useMutation({
    mutationFn: async () => {
      const prompt = api.fixPrompt(appId, findingId);
      const text = prompt.then((p) => new Blob([p.text], { type: "text/plain" }));
      // Started before the answer is here, because Safari only allows it right after the click.
      const written = navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).then(
        () => true,
        () => false,
      );
      const done = await prompt;
      if (!(await written)) throw new Error("Couldn't copy. Let this site use your clipboard, then try again.");
      return done;
    },
  });
  return (
    <div className={`flex flex-col items-start gap-2 ${end ? "sm:items-end sm:text-right" : ""}`}>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" disabled={copy.isPending} onClick={() => copy.mutate()}>
          Copy fix prompt
        </button>
        {children}
      </div>
      <p className="small muted" role="status">
        {copy.data
          ? `Copied ${plural(copy.data.findings, "finding")}${copy.data.more ? ", starting with the most serious" : ""}. Paste it into your coding agent, then check its work.`
          : what}
      </p>
      {copy.error && <Alert>{copy.error.message}</Alert>}
    </div>
  );
}

/** What a scan didn't check, so a short list of findings isn't taken for more than it is. */
const Notes = ({ notes }: { notes: string[] }) =>
  notes.map((n) => (
    <p key={n} className="flex max-w-[70ch] gap-2">
      <span className="pt-0.5 text-(--medium)">
        <Icon name="warn" />
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{n}</span>
    </p>
  ));

/** Which release rules something doesn't meet, or how it does on each of them. */
export function RuleResults({ checks, all = false }: { checks: CheckResult[]; all?: boolean }) {
  const failing = checks.filter((c) => all || c.result !== "pass");
  if (!failing.length) return all ? <p>The release rules don't check anything for this risk tier.</p> : null;
  return (
    <ul className="flex flex-col gap-2" aria-label="Release rules">
      {failing.map((c) => (
        <li key={c.check} className="flex gap-2">
          <span
            className={`pt-0.5 ${{ block: "text-(--critical)", warn: "text-(--medium)", pass: "text-(--ok)" }[c.result]}`}
          >
            <Icon name={({ block: "block", warn: "warn", pass: "ok" } as const)[c.result]} />
          </span>
          <span className="min-w-0">
            <strong>{{ block: "Blocks", warn: "Warning", pass: "Pass" }[c.result]}:</strong>{" "}
            {c.result === "pass" ? passLabel(c.check) : failText(c)}
            {c.waiting > 0 &&
              `. The AI review ruled out ${c.waiting === c.findings ? (c.waiting === 1 ? "it" : "all of them") : c.waiting}, and a reviewer has to agree`}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** How a result looks. Without a good scan there's no result. */
export const OUTCOME_STATUS = {
  blocked: "blocked",
  needs_approval: "needs_review",
  approved: "approved",
  passed: "passed",
  unknown: "scan_failed",
} as const;

/** What the release rules say about the problems that a pull request adds. Its findings aren't the app's. */
function PullResult({ scan, adds }: { scan: Scan; adds: NonNullable<Scan["adds"]> }) {
  const { branch } = scan;
  const outcome = adds.release?.outcome;
  const text = {
    blocked: "The release rules block what this pull request adds.",
    needs_approval: "Nothing that this pull request adds is blocked. A reviewer or an admin still has to approve it.",
    approved: "A person approved this version of the pull request.",
    passed: "The release rules pass what this pull request adds.",
    unknown: "This scan doesn't count as a pass, so nobody knows if the pull request is safe.",
  };
  return (
    <>
      {adds.release && outcome && (
        <section className="card flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2>Release rules</h2>
            <Status status={OUTCOME_STATUS[outcome]} />
          </div>
          <p className="max-w-[70ch]">{text[outcome]}</p>
          <RuleResults checks={adds.release.checks} />
          <AskApproval
            appId={scan.app.id}
            scanId={scan.id}
            approval={adds.approval}
            needed={outcome === "needs_approval"}
          />
          <p className="small muted">
            Only what's new compared with the last scan of {branch} counts. Nothing here changes the app until it's
            merged.
          </p>
        </section>
      )}
      {adds.findings.length > 0 && (
        <section className="card overflow-hidden" aria-labelledby="adds">
          <div className="border-b border-(--line) px-4 py-3">
            <h2 id="adds">New in this pull request</h2>
            <p className="small muted">
              If {branch} fixed one of these since this work started, bring the pull request up to date with it.
            </p>
          </div>
          {adds.more && <p className="px-4 pt-3">Showing the 1,000 most serious.</p>}
          <ul>
            {adds.findings.map((f, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes, and two can look the same
              <li key={i} className="border-b border-(--line) last:border-0">
                <details>
                  <summary className="finding-row">
                    <Severity level={f.severity} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-semibold [overflow-wrap:anywhere]">{f.title}</span>
                      <span className="small muted [overflow-wrap:anywhere]">
                        {f.path}
                        {f.line && `:${f.line}`}
                      </span>
                    </span>
                  </summary>
                  <div className="flex flex-col gap-3 border-t border-(--line) p-4">
                    <p className="max-w-[70ch] whitespace-pre-line [overflow-wrap:anywhere]">{f.message}</p>
                    {f.standard && (
                      <Link
                        to="/policies/$id/versions/$version"
                        params={{ id: f.standard.id, version: String(f.standard.version) }}
                        className="inline-flex min-h-6 items-center self-start"
                      >
                        Read the policy
                      </Link>
                    )}
                    {f.snippet && <Code snippet={f.snippet} line={f.line} />}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Where an app stands, in words, and what its last scan found. */
export function ReleaseStatus({ app }: { app: App }) {
  const last = app.lastScan;
  const counts = app.openFindings && countsText(app.openFindings);
  const reach = app.openReach;
  const first = reach ? reach.live + reach.unknown : 0;
  const blocking = app.release?.checks.filter((c) => c.result === "block") ?? [];
  const onlySystems = blocking.length > 0 && blocking.every((c) => c.check === "sensitive-systems");
  const aboutOwner = ["missing-owner", "late-review"];
  const onlyOwner = blocking.length > 0 && blocking.every((c) => aboutOwner.includes(c.check));
  const text = {
    retired: "This app is no longer in use. Its record and history stay here.",
    not_scanned: app.source
      ? `Palouse knows where this app's code is but hasn't scanned it yet.${app.canEdit ? " Press Scan to check it for leaked secrets, unsafe code and packages with known flaws." : ""}`
      : "Palouse hasn't scanned this app's code. It's registered by URL only, so nobody has looked at its source.",
    scanning: "Palouse is scanning the code now. It usually takes a minute or two, and you can leave this page.",
    scan_failed: last?.error ?? "The last scan failed, so nobody knows if this app is safe.",
    needs_review: !last
      ? "Palouse hasn't seen this app's code. Link its repo or upload it to have it scanned. If you can't, a reviewer or an admin has to approve the app for its address and the systems it uses."
      : "The release rules found nothing that blocks this app. A reviewer or an admin still has to approve it.",
    passed: "The release rules found nothing that blocks this app, and nobody has to approve it.",
    blocked: onlySystems
      ? "The release rules block this app until a reviewer or an admin approves the systems it uses. See which ones under Systems it uses."
      : onlyOwner
        ? "The release rules block this app until it has an owner who says that it's still needed."
        : app.canEdit
          ? `The release rules block this app. Fix what's listed here, then ${last ? "scan it" : "check its address"} again.`
          : "The release rules block this app. Its owner, reviewers and admins can see why.",
    approved: !last
      ? "A person approved this app for its address and the systems it uses. Palouse hasn't seen its code."
      : "The release rules found nothing that blocks this app, and a person approved this version of the code.",
  }[app.status];
  const judged = ["blocked", "needs_review", "approved", "passed"].includes(app.status);
  return (
    <section className="card flex flex-col gap-3 p-5" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3">
        <h2>Release status</h2>
        <Status status={app.status} />
      </div>
      <p className="max-w-[70ch]">{text}</p>
      {judged && app.release && <RuleResults checks={app.release.checks} />}
      {judged && app.canEdit && (
        <AskApproval
          key={last?.id ?? "details"}
          appId={app.id}
          scanId={last?.id ?? null}
          approval={app.approval}
          needed={app.status === "needs_review"}
        />
      )}
      {judged && counts && (
        <p className="max-w-[70ch]">
          Open findings: {counts}.{" "}
          {reach?.dev
            ? first
              ? `Start with the ${first} that may affect the live app.`
              : "They're all in tools that build or test the app, not in what people use."
            : "Start with the most serious."}
        </p>
      )}
      {app.status === "scanning" && last && <Progress scan={last} />}
      {app.status !== "retired" && last && <Notes notes={last.notes} />}
      {app.status === "scan_failed" && counts && <p>Open findings: {counts}.</p>}
      {last?.finishedAt && app.status !== "retired" && (
        <p className="small muted">
          Last scanned {formatMoment(last.finishedAt)}
          {last.commit && `, ${last.branch} at ${last.commit.slice(0, 7)}`}
        </p>
      )}
      {!app.source && app.status !== "retired" && app.canEdit && (
        <Link to="/apps/$id/repo" params={{ id: app.id }} className="btn self-start">
          Link its repo
        </Link>
      )}
    </section>
  );
}

/** What the AI review learned about the app, what it ruled out and what nobody looked at. */
function Review({ review: r }: { review: ScanReview }) {
  const exposure = { public: "Anyone on the internet", internal: "Only people inside the company", unknown: null };
  const missing = "The repo doesn't say";
  const list = (items: string[]) => items.join(", ") || missing;
  const RESULT = { on: "On", off: "Off", not_checked: "Not checked" };
  const parts: { title: string; items: { key: string; head: string; text?: string; place?: string }[] }[] = [
    {
      title: "Ruled out",
      items: r.ruledOut.map((o) => ({
        key: `${o.path}${o.line}${o.title}`,
        head: o.title,
        text: o.reason,
        place: `${o.path}:${o.line}`,
      })),
    },
    {
      title: "Input from outside",
      items: r.inputs.map((i) => ({
        key: `${i.path}${i.line}${i.from}${i.to}`,
        head: i.from,
        text: i.to,
        place: `${i.path}:${i.line}`,
      })),
    },
    {
      title: "Known risks in the docs",
      items: r.knownRisks.map((k) => ({ key: k.path + k.detail, head: k.detail, place: k.path })),
    },
    {
      title: "Not covered",
      items: r.notCovered.map((n) => ({ key: n, head: n })),
    },
    {
      title: "Reliability advice, not security",
      items: r.advice.map((a) => ({ key: a.title, head: a.title, text: a.detail })),
    },
  ];
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="ai-review">
      <div>
        <h2 id="ai-review">AI review</h2>
        <p className="small muted">
          {r.model} read {plural(r.filesRead, "file")}
          {r.filesLeft > 0 && `. ${r.filesLeft} more didn't fit`}. It can be wrong, so check what matters.
        </p>
      </div>
      <dl className="facts">
        <dt>Who can reach it</dt>
        <dd>{exposure[r.profile.exposure] ?? missing}</dd>
        <dt>Who signs in</dt>
        <dd>{r.profile.signIn ?? missing}</dd>
        <dt>Secrets it holds</dt>
        <dd>{list(r.profile.secrets)}</dd>
        <dt>What it can change</dt>
        <dd>{list(r.profile.canChange)}</dd>
        <dt>Hosted on</dt>
        <dd>{r.profile.hosting ?? missing}</dd>
        {r.checks.map((c) => (
          <Fragment key={c.name}>
            <dt>{c.name}</dt>
            <dd>
              {RESULT[c.result]}. {c.detail}
            </dd>
          </Fragment>
        ))}
      </dl>
      {parts
        .filter((p) => p.items.length)
        .map((p) => (
          <details key={p.title} className="border-t border-(--line) pt-2" open={p.title === "Not covered"}>
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">
              {p.title} <span className="muted font-normal tabular-nums">{p.items.length}</span>
            </summary>
            <ul className="flex flex-col gap-3 pb-2">
              {p.items.map((i) => (
                <li key={i.key} className="[overflow-wrap:anywhere]">
                  <span className={i.text ? "font-medium" : ""}>{i.head}</span>
                  {i.text && <span className="block">{i.text}</span>}
                  {i.place && <span className="small muted block font-mono">{i.place}</span>}
                </li>
              ))}
            </ul>
          </details>
        ))}
    </section>
  );
}

export function AppFindings({ app }: { app: App }) {
  // Part of the key, so a finished scan brings new results without a reload. A change to the app does too, because
  // removing its address hides the last check of it.
  const at = `${app.updatedAt} ${app.lastScan?.finishedAt} ${app.lastCheck?.finishedAt}`;
  const findings = useQuery({ ...queries.findings("open", app.id, at), placeholderData: keepPreviousData });
  const history = useQuery({
    ...queries.scans(app.id, [app.lastScan, app.lastCheck], app.updatedAt),
    placeholderData: keepPreviousData,
  });
  const pulls = useQuery({ ...queries.pullScans(app.id), enabled: !!app.source });
  const error = findings.error ?? history.error ?? pulls.error;
  if (error) return <Alert>{error.message}</Alert>;
  if (!history.data?.length && !pulls.data?.length) return null;
  return (
    <>
      {!!findings.data?.findings.length && (
        <section className="card overflow-hidden" aria-labelledby="open-findings">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-(--line) px-4 py-3">
            <h2 id="open-findings">Open findings</h2>
            {app.sourceKind !== "url" && <CopyPrompt appId={app.id} end />}
          </div>
          {findings.data.more && <p className="px-4 pt-3">Showing the 1,000 most serious.</p>}
          <ByReach findings={findings.data.findings} />
        </section>
      )}
      {!!pulls.data?.length && (
        <section className="card overflow-hidden" aria-labelledby="pull-requests">
          <div className="border-b border-(--line) px-4 py-3">
            <h2 id="pull-requests">Pull requests</h2>
            <p className="small muted">They don't change this app's findings or status until they're merged.</p>
          </div>
          <ul>
            {pulls.data.map((s) => (
              <li key={s.id} className="border-b border-(--line) last:border-0">
                <Link to="/scans/$id" params={{ id: s.id }} className="finding-row">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">Pull request #{s.pull}</span>
                    <span className="small muted">
                      {[
                        s.counts && `adds ${plural(s.counts.opened, "problem")}, fixes ${s.counts.resolved}`,
                        s.commit && `commit ${s.commit.slice(0, 7)}`,
                        formatMoment(s.createdAt),
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </span>
                  </span>
                  <ScanState status={s.status} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!history.data?.length && (
        <section className="card overflow-hidden" aria-labelledby="scans">
          <h2 id="scans" className="border-b border-(--line) px-4 py-3">
            Scans
          </h2>
          <ul>
            {history.data.map((s) => (
              <li key={s.id} className="border-b border-(--line) last:border-0">
                <Link to="/scans/$id" params={{ id: s.id }} className="finding-row">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">{formatMoment(s.createdAt)}</span>
                    <span className="small muted">{scanLine(s)}</span>
                  </span>
                  <ScanState status={s.status} kind={s.kind} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
const scanLine = (s: ScanSummary) =>
  [
    s.kind === "url" && "live address",
    s.outside && `sent by ${outsideLabel(s.outside)}`,
    s.counts && `${s.counts.opened} new, ${s.counts.resolved} fixed`,
    s.commit && `commit ${s.commit.slice(0, 7)}`,
    s.uploadHash && "uploaded",
    s.trigger === "outside"
      ? null
      : s.trigger === "manual"
        ? s.requestedBy && `by ${s.requestedBy}`
        : s.trigger === "push"
          ? "new code"
          : s.kind === "url"
            ? "weekly"
            : "nightly",
  ]
    .filter(Boolean)
    .join(", ");

export function ScanDetail() {
  const { id } = useParams({ from: "/shell/scans/$id" });
  const { data: s } = useSuspenseQuery({
    ...queries.scan(id),
    refetchInterval: (q) => (q.state.data?.finishedAt ? false : 2_000),
  });
  return (
    <>
      <PageHeader
        back={
          <Back to="/apps/$id" params={{ id: s.app.id }}>
            {s.app.name}
          </Back>
        }
        title={
          s.outside
            ? `${outsideLabel(s.outside)}${s.pull === null ? "" : ` on pull request #${s.pull}`}`
            : s.pull !== null
              ? `Pull request #${s.pull}`
              : `${s.url === null ? "Scan" : "Address check"} from ${formatMoment(s.createdAt)}`
        }
        sub={
          s.outside
            ? `Results that your own scanner sent on ${formatMoment(s.createdAt)}`
            : s.pull !== null
              ? `Its code from ${formatMoment(s.createdAt)}, compared with ${s.branch}`
              : s.trigger === "push"
                ? `Started by new code on ${s.branch}`
                : s.trigger === "schedule"
                  ? `Palouse does this every ${s.kind === "url" ? "week" : "night"}`
                  : s.requestedBy
                    ? `Started by ${s.requestedBy}`
                    : "Started by someone who has left"
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3 p-5" aria-live="polite">
            <div className="flex flex-wrap items-center gap-3">
              <h2>Result</h2>
              <ScanState status={s.status} kind={s.kind} />
            </div>
            <p className="max-w-[70ch]">
              {s.error ??
                (s.counts && s.pull !== null
                  ? `It adds ${plural(s.counts.opened, "problem")}${s.outside ? "" : ` and fixes ${s.counts.resolved}`}.`
                  : s.counts
                    ? `${s.counts.opened} new and ${s.counts.resolved} fixed. After ${s.outside ? "these results" : s.url === null ? "this scan" : "this check"}, the app had ${countsText(s.counts) || "no"} open findings.`
                    : s.url === null
                      ? "This usually takes a minute or two."
                      : "This usually takes less than a minute.")}
            </p>
            {!s.finishedAt && s.url === null && <Progress scan={s} />}
            <Notes notes={s.notes} />
            {s.pull === null && s.counts && SEVERITIES.some((level) => s.counts?.[level]) && (
              <CopyPrompt appId={s.app.id} what="Covers everything open in the app now, for a coding agent.">
                <Link to="/apps/$id" params={{ id: s.app.id }} hash="open-findings" className="btn">
                  See open findings
                </Link>
              </CopyPrompt>
            )}
            {s.runs.length > 0 && (
              <ul>
                {s.runs.map((r) => (
                  <li key={r.tool} className="flex items-center gap-3 border-t border-(--line) py-2.5 last:pb-0">
                    <span className="min-w-0 flex-1">
                      {toolLabel(r.tool)} <span className="muted">{r.version}</span>
                      {r.error && <span className="small danger block">{r.error}</span>}
                    </span>
                    {!s.outside && <span className="muted tabular-nums">{(r.ms / 1000).toFixed(1)}s</span>}
                    <ScanState status={r.ok ? "done" : "failed"} />
                  </li>
                ))}
              </ul>
            )}
          </section>
          {s.outsideResults.length > 0 && (
            <section className="card overflow-hidden" aria-labelledby="outside-results">
              <div className="border-b border-(--line) px-4 py-3">
                <h2 id="outside-results">From your own scanners</h2>
                <p className="small muted">The release rules don't count these until the pull request is merged.</p>
              </div>
              <ul>
                {s.outsideResults.map((o) => (
                  <li key={o.id} className="border-b border-(--line) last:border-0">
                    <Link to="/scans/$id" params={{ id: o.id }} className="finding-row">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="font-semibold [overflow-wrap:anywhere]">{outsideLabel(o.outside ?? "")}</span>
                        <span className="small muted">
                          {o.counts && `adds ${plural(o.counts.opened, "problem")}, `}
                          {o.commit && `commit ${o.commit.slice(0, 7)}, `}
                          {formatMoment(o.createdAt)}
                        </span>
                      </span>
                      <ScanState status={o.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {s.finishedAt && s.adds && <PullResult scan={s} adds={s.adds} />}
          {s.review && <Review review={s.review} />}
        </div>
        <aside className="card flex flex-col gap-3.5 p-5">
          <h2>{s.url === null ? "What was scanned" : "What was checked"}</h2>
          <dl className="facts">
            {s.url !== null ? (
              <>
                <dt>Address</dt>
                <dd className="[overflow-wrap:anywhere]">
                  <a href={s.url} target="_blank" rel="noreferrer">
                    {s.url}
                  </a>
                </dd>
              </>
            ) : s.repo ? (
              <>
                <dt>Repo</dt>
                <dd>
                  <a href={s.repo.url} target="_blank" rel="noreferrer">
                    {s.repo.fullName}
                  </a>
                </dd>
                {s.repo.folder && (
                  <>
                    <dt>Folder</dt>
                    <dd>{s.repo.folder}</dd>
                  </>
                )}
                {s.pull !== null && (
                  <>
                    <dt>Pull request</dt>
                    <dd>
                      <a href={`${s.repo.url}/pull/${s.pull}`} target="_blank" rel="noreferrer">
                        #{s.pull}
                      </a>
                    </dd>
                  </>
                )}
                <dt>{s.pull === null ? "Branch" : "Into"}</dt>
                <dd>{s.branch}</dd>
                <dt>Commit</dt>
                <dd className="font-mono text-[13px]">{s.commit?.slice(0, 12) ?? "Not read"}</dd>
              </>
            ) : (
              <>
                <dt>Code</dt>
                <dd>Uploaded as a zip</dd>
                <dt>SHA-256</dt>
                <dd className="font-mono text-[13px] [overflow-wrap:anywhere]">{s.uploadHash}</dd>
              </>
            )}
            {!s.outside && (
              <>
                <dt>{s.url === null ? "Files" : "Pages and scripts"}</dt>
                <dd>{s.files ?? "Not read"}</dd>
              </>
            )}
            {s.url === null && !s.outside && (
              <>
                <dt>Known flaws as of</dt>
                <dd>{s.vulnerabilityDataAt ? formatMoment(s.vulnerabilityDataAt) : "Not read"}</dd>
              </>
            )}
          </dl>
          <p className="small muted">
            {s.outside
              ? "Palouse didn't see the code that this tool read. It keeps the rule, the message, the file and the line, and no code."
              : s.url !== null
                ? "Palouse only sees what any visitor gets. It doesn't sign in, send forms or try other addresses."
                : s.repo
                  ? "Only the newest code is scanned. Secrets deleted in older commits aren't found."
                  : "The code itself wasn't kept. The SHA-256 of a zip shows if it's the same one."}
          </p>
        </aside>
      </div>
    </>
  );
}
