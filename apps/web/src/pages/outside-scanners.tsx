import { type App, type OutsideScanner, outsideLabel } from "@palouse/schemas";
import { Alert } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, queryClient } from "../api.ts";
import { formatMoment, plural } from "../format.ts";
import { useMe } from "../layout.tsx";
import { ScanState } from "./findings.tsx";

/** The company's own scanners that sent results about this app, and when each last did. */
export function OutsideScanners({ app, scanners }: { app: App; scanners: OutsideScanner[] }) {
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="outside-scanners">
      <h2 id="outside-scanners">Your own scanners</h2>
      <ul className="flex flex-col gap-3">
        {scanners.map((s) => (
          <Scanner key={s.tool} app={app} scanner={s} />
        ))}
      </ul>
    </section>
  );
}

function Scanner({ app, scanner: s }: { app: App; scanner: OutsideScanner }) {
  const { org } = useMe();
  const [asking, setAsking] = useState(false);
  const name = outsideLabel(s.tool);
  const clear = useMutation({
    mutationFn: () => api.clearResults(app.id, { tool: s.tool }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <li className="flex flex-col items-start gap-1.5 border-t border-(--line) pt-3 first:border-0 first:pt-0">
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span className="font-semibold [overflow-wrap:anywhere]">{name}</span>
        <ScanState status={s.status} kind="outside" />
      </div>
      <span className="small muted">
        Last sent {formatMoment(s.finishedAt)}
        {s.commit && `, commit ${s.commit.slice(0, 7)}`}. {plural(s.findings, "open finding")}.
      </span>
      {!s.current && <span className="small">It was about code that this app isn't linked to anymore.</span>}
      <Link
        to="/scans/$id"
        params={{ id: s.scanId }}
        aria-label={`See the last result from ${name}`}
        className="small inline-flex min-h-6 items-center"
      >
        See the last result
      </Link>
      {clear.error && <Alert>{clear.error.message}</Alert>}
      {org.role !== "member" &&
        (asking ? (
          <>
            <p className="small" role="status">
              Stop using {name} here? Its findings move to Cleared, not Fixed. If the release rules ask for it, it
              counts as missing.
            </p>
            <div className="flex flex-wrap gap-2">
              {/* Where "Stop using it" was, so a double click changes nothing. */}
              <button key="keep" type="button" className="btn" onClick={() => setAsking(false)}>
                Keep it
              </button>
              <button
                key="yes"
                type="button"
                className="btn danger"
                disabled={clear.isPending}
                onClick={() => clear.mutate()}
              >
                Yes, stop using it
              </button>
            </div>
          </>
        ) : (
          <button
            key="ask"
            type="button"
            className="btn"
            aria-label={`Stop using ${name}`}
            onClick={() => setAsking(true)}
          >
            Stop using it
          </button>
        ))}
    </li>
  );
}
