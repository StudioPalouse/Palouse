import type { System } from "@palouse/schemas";
import { Alert, TextField } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ApiError, api, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, plural, TIER_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

export function Systems() {
  const { data: systems } = useSuspenseQuery(queries.systems);
  const { q = "" } = useSearch({ strict: false }) as { q?: string | number };
  const [search, setSearch] = useState(String(q));
  const wanted = search.trim().toLowerCase();
  const shown = systems.filter((s) => [s.name, ...s.apps.map((a) => a.name)].join(" ").toLowerCase().includes(wanted));
  return (
    <>
      <PageHeader title="Systems" sub="What your apps connect to, and which apps depend on each one." />
      {systems.length === 0 ? (
        <p className="card p-5">
          Nothing here yet. Systems appear when you add an app that uses them. <Link to="/apps/new">Add an app</Link>
        </p>
      ) : (
        <>
          <input
            type="search"
            aria-label="Search systems"
            placeholder="Search systems and apps"
            className="input sm:max-w-[280px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {shown.length === 0 && <p className="card p-5">No systems match that search.</p>}
          <ul className="grid gap-4 lg:grid-cols-2">
            {shown.map((s) => (
              <SystemCard key={s.id} system={s} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function SystemCard({ system }: { system: System }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="card flex flex-col gap-3 p-5">
      {editing ? (
        <Rename system={system} onDone={() => setEditing(false)} />
      ) : (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="[overflow-wrap:anywhere]">{system.name}</h2>
            <p className="small muted">{plural(system.apps.length, "app")} in use</p>
          </div>
          {system.canRename && (
            <button type="button" className="btn" aria-label={`Rename ${system.name}`} onClick={() => setEditing(true)}>
              Rename
            </button>
          )}
        </div>
      )}
      {system.apps.length > 0 && (
        <ul>
          {system.apps.map((a) => (
            <li key={a.id} className="border-t border-(--line) py-2.5 last:pb-0">
              <Link to="/apps/$id" params={{ id: a.id }} className="row-link [overflow-wrap:anywhere]">
                {a.name}
              </Link>
              <div className="small muted">
                {CLASS_LABEL[a.classification]} data, {TIER_LABEL[a.riskTier].toLowerCase()} app
                {a.detected && ", found in its code"}
              </div>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Rename({ system, onDone }: { system: System; onDone: () => void }) {
  const { org } = useMe();
  const [name, setName] = useState(system.name);
  const save = useMutation({
    mutationFn: (combine: boolean) => api.updateSystem(system.id, { name, combine }),
    onSuccess: async () => {
      await Promise.all(["systems", "apps"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
      onDone();
    },
  });
  const taken = org.role !== "member" && save.error instanceof ApiError && save.error.status === 409;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      <TextField
        label="System name"
        value={name}
        maxLength={120}
        required
        onChange={(e) => {
          setName(e.target.value);
          save.reset();
        }}
      />
      {save.error && (
        <Alert>
          {save.error.message}
          {taken && ". Combine them if they're the same thing. This can't be undone."}
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        {taken ? (
          <button type="button" className="btn btn-primary" disabled={save.isPending} onClick={() => save.mutate(true)}>
            Combine them
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            Save
          </button>
        )}
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
