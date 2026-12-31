import { type App, CLASSIFICATIONS, type Classification, type SeenHost } from "@palouse/schemas";
import { Alert, SelectField, TextField } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api, modulesOn, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, plural } from "../format.ts";
import { useMe } from "../layout.tsx";
import { NeedLine } from "./system-approvals.tsx";

/** Where Palouse found something in the code. */
export function Evidence({ items = [] }: { items?: string[] | undefined }) {
  return items.length ? <div className="small muted [overflow-wrap:anywhere]">Found: {items.join(", ")}</div> : null;
}

/** What the app uses, as people say, and what its code says that nobody has confirmed yet. */
export function AppSystems({ app }: { app: App }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [said, setSaid] = useState("");
  const seen = app.status === "retired" ? null : app.seen;
  /** The question that was answered is gone, so the keyboard goes back to the top of the card. */
  const answered = (message: string) => {
    setSaid(message);
    heading.current?.focus();
  };
  return (
    <section className="card flex flex-col gap-2.5 p-5" aria-labelledby="app-systems">
      <h2 id="app-systems" ref={heading} tabIndex={-1}>
        Systems it uses
      </h2>
      <p role="status" className={said ? "small" : "sr-only"}>
        {said}
      </p>
      {app.systems.length === 0 && <p>None listed.</p>}
      {!modulesOn("systems") && app.systems.length > 0 && (
        <Link to="/systems" className="small inline-flex min-h-6 items-center self-start">
          See every system
        </Link>
      )}
      {app.systems.map((s) => (
        <div key={s.id}>
          {s.name}
          <div className="small muted">{CLASS_LABEL[s.classification]} data</div>
          {s.missing ? (
            <div className="small">
              The last scan didn't find it in the code anymore.
              {app.canEdit && " If the app stopped using it, choose Edit and remove it."}
            </div>
          ) : (
            <Evidence items={s.evidence} />
          )}
          <NeedLine need={s.approval} name={s.name} />
        </div>
      ))}
      {!!seen?.systems.length && (
        <div className="flex flex-col gap-3 border-t border-(--line) pt-3">
          <h3>Found in the code</h3>
          <p className="small muted">The last scan saw these. Add the ones it really uses.</p>
          {seen.systems.map((s) => (
            <SeenSystem key={s.key} appId={app.id} system={s} onAnswer={answered} />
          ))}
        </div>
      )}
      {!!seen?.hosts.length && <Hosts appId={app.id} hosts={seen.hosts} onAnswer={answered} />}
    </section>
  );
}

const saved = (appId: string, app: App) => {
  queryClient.setQueryData(queries.app(appId).queryKey, app);
  // The answer holds the app as it is now. Everything else is read again when someone opens it.
  return queryClient.invalidateQueries({ refetchType: "none" });
};

function Sensitivity({ value, onChange }: { value: string; onChange: (value: Classification) => void }) {
  return (
    <SelectField
      label="How sensitive is its data?"
      required
      value={value}
      onChange={(e) => onChange(e.target.value as Classification)}
    >
      <option value="" disabled>
        Choose one
      </option>
      {CLASSIFICATIONS.map((c) => (
        <option key={c} value={c}>
          {CLASS_LABEL[c]}
        </option>
      ))}
    </SelectField>
  );
}

function SeenSystem({
  appId,
  system,
  onAnswer,
}: {
  appId: string;
  system: NonNullable<App["seen"]>["systems"][number];
  onAnswer: (message: string) => void;
}) {
  const { org } = useMe();
  const [adding, setAdding] = useState(false);
  const [classification, setClassification] = useState<Classification | "">("");
  const add = useMutation({
    mutationFn: (c: Classification) => api.addSeenSystem(appId, { key: system.key, classification: c }),
    onSuccess: (app) => {
      onAnswer(`${system.name} added.`);
      return saved(appId, app);
    },
  });
  const dismiss = useMutation({
    mutationFn: () => api.dismissSeenSystem(appId, system.key),
    onSuccess: (app) => {
      onAnswer(`${system.name} won't be suggested again unless something new points to it.`);
      return saved(appId, app);
    },
  });
  const error = add.error ?? dismiss.error;
  const busy = add.isPending || dismiss.isPending;
  return (
    <form
      className="flex flex-col gap-2"
      aria-label={system.name}
      onSubmit={(e) => {
        e.preventDefault();
        if (classification) add.mutate(classification);
      }}
    >
      <div>
        {system.name}
        <Evidence items={system.evidence} />
        <NeedLine need={system.approval} name={system.name} seen />
        {system.approval && org.role === "member" && (
          <p className="small muted">If the app doesn't use it, ask a reviewer or an admin to say so.</p>
        )}
      </div>
      {adding && <Sensitivity value={classification} onChange={setClassification} />}
      {error && <Alert>{error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {adding ? (
          <>
            <button key="save" type="submit" className="btn btn-primary" disabled={busy}>
              Add {system.name}
            </button>
            <button key="cancel" type="button" className="btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button
              key="add"
              type="button"
              className="btn"
              aria-label={`Add ${system.name}`}
              onClick={() => setAdding(true)}
            >
              Add
            </button>
            {!(system.approval && org.role === "member") && (
              <button
                key="no"
                type="button"
                className="btn"
                aria-label={`${system.name} isn't used`}
                disabled={busy}
                onClick={() => dismiss.mutate()}
              >
                Not used
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}

function Hosts({ appId, hosts, onAnswer }: { appId: string; hosts: SeenHost[]; onAnswer: (message: string) => void }) {
  const [naming, setNaming] = useState<string | null>(null);
  return (
    <details className="border-t border-(--line) pt-3">
      <summary className="min-h-11 cursor-pointer py-2">
        {plural(hosts.length, "other address", "other addresses")} it calls
      </summary>
      <p className="small muted mt-2">
        Palouse doesn't know what these are. If one is a system of yours, name it once and Palouse will recognize it in
        every app.
      </p>
      <ul className="mt-3 flex flex-col gap-3">
        {hosts.map((h) => (
          <li key={h.host} className="flex flex-col items-start gap-2">
            <div className="[overflow-wrap:anywhere]">
              {h.host}
              <div className="small muted">In {h.places.join("; ")}</div>
            </div>
            {naming === h.host ? (
              <NameHost appId={appId} host={h.host} onCancel={() => setNaming(null)} onAnswer={onAnswer} />
            ) : (
              <button type="button" className="btn" aria-label={`Name ${h.host}`} onClick={() => setNaming(h.host)}>
                Name it
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function NameHost({
  appId,
  host,
  onCancel,
  onAnswer,
}: {
  appId: string;
  host: string;
  onCancel: () => void;
  onAnswer: (message: string) => void;
}) {
  const { data: known } = useSuspenseQuery(queries.systems);
  const [name, setName] = useState("");
  const [classification, setClassification] = useState<Classification | "">("");
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => box.current?.querySelector("input")?.focus(), []);
  const save = useMutation({
    mutationFn: (c: Classification) => api.nameHost(appId, { host, name: name.trim(), classification: c }),
    onSuccess: (app) => {
      onAnswer(`${name.trim()} added.`);
      return saved(appId, app);
    },
  });
  return (
    <form
      ref={box}
      className="flex w-full flex-col gap-2"
      aria-label={`Name ${host}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (classification) save.mutate(classification);
      }}
    >
      <datalist id="systems-to-name">
        {known.map((s) => (
          <option key={s.id} value={s.name} />
        ))}
      </datalist>
      <TextField
        label="Which system is it?"
        required
        maxLength={120}
        list="systems-to-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Sensitivity value={classification} onChange={setClassification} />
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          Save
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
