import {
  type App,
  BUILDER_TOOLS,
  type BuilderTool,
  CLASSIFICATIONS,
  type Classification,
  type CreateAppInput,
  type DataSourceInput,
  RISK_TIERS,
  type RiskTier,
} from "@palouse/schemas";
import { Alert, SelectField, TextField } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ApiError, api, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, TIER_LABEL } from "../format.ts";
import { PageHeader } from "../layout.tsx";

const NEW = "new";

export function NewApp() {
  return (
    <>
      <PageHeader
        back
        title="Add an app"
        sub="For apps you know about but can't share the source of, like Power Apps or Retool."
      />
      <AppForm />
    </>
  );
}

export function EditApp() {
  const { id } = useParams({ from: "/shell/apps/$id/edit" });
  const { data: app } = useSuspenseQuery(queries.app(id));
  return (
    <>
      <PageHeader back title={`Edit ${app.name}`} sub="Every change goes in the activity log." />
      <AppForm app={app} />
    </>
  );
}

function AppForm({ app }: { app?: App }) {
  const navigate = useNavigate();
  const { data: people } = useSuspenseQuery(queries.people);
  const { data: teams } = useSuspenseQuery(queries.teams);
  const [owner, setOwner] = useState(app?.owner?.id ?? "");
  const [team, setTeam] = useState(app?.team?.id ?? "");
  const [url, setUrl] = useState(app?.deployedUrl ?? "");
  const [sources, setSources] = useState<(DataSourceInput & { key: number })[]>(
    (app?.dataSources ?? []).map((s, key) => ({ ...s, key })),
  );
  const urlChanged = url.trim() !== (app?.deployedUrl ?? "");

  const save = useMutation({
    mutationFn: async (form: FormData) => {
      const text = (name: string) => String(form.get(name) ?? "").trim();
      // Create a new owner or team first, and keep it selected in case saving the app fails.
      let ownerId = owner;
      if (owner === NEW) {
        ownerId = (await api.createPerson(text("newOwner"))).id;
        await queryClient.invalidateQueries({ queryKey: ["people"] });
        setOwner(ownerId);
      }
      let teamId = team;
      if (team === NEW) {
        teamId = (await api.createTeam(text("newTeam"))).id;
        await queryClient.invalidateQueries({ queryKey: ["teams"] });
        setTeam(teamId);
      }
      const input: CreateAppInput = {
        name: text("name"),
        description: text("description"),
        ownerId: ownerId || null,
        teamId: teamId || null,
        builderTool: text("builderTool") as BuilderTool,
        deployedAt: text("deployedAt") || null,
        riskTier: text("riskTier") as RiskTier,
        dataSources: sources
          .map(({ name, classification }) => ({ name: name.trim(), classification }))
          .filter((s) => s.name),
        ...(!app || urlChanged ? { deployedUrl: url.trim() || null } : {}),
        ...(form.get("urlAuthorized") ? { urlAuthorized: true } : {}),
      };
      return app ? api.updateApp(app.id, input) : api.createApp(input);
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ["apps"] });
      await navigate({ to: "/apps/$id", params: { id: saved.id } });
    },
  });
  const error = save.error;
  const errorFor = (field: string) => (error instanceof ApiError && error.field === field ? error.message : undefined);
  const edit = (key: number, change: Partial<DataSourceInput>) =>
    setSources((all) => all.map((s) => (s.key === key ? { ...s, ...change } : s)));

  return (
    <form
      className="card flex max-w-[760px] flex-col gap-5 p-5"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <TextField label="Name" name="name" defaultValue={app?.name} maxLength={120} required error={errorFor("name")} />
      <TextField
        label="What it does"
        name="description"
        defaultValue={app?.description}
        maxLength={500}
        placeholder="Matches carrier invoices to loads"
      />
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField
          label="Owner"
          hint="Who answers for this app"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">No owner yet</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={NEW}>Someone new</option>
        </SelectField>
        <SelectField label="Team" value={team} onChange={(e) => setTeam(e.target.value)}>
          <option value="">Not set</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
          <option value={NEW}>New team</option>
        </SelectField>
        {owner === NEW && <TextField label="New owner's name" name="newOwner" maxLength={120} required />}
        {team === NEW && <TextField label="New team's name" name="newTeam" maxLength={120} required />}
        <SelectField label="Built with" name="builderTool" defaultValue={app?.builderTool ?? "unknown"}>
          {Object.entries(BUILDER_TOOLS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Risk tier"
          name="riskTier"
          defaultValue={app?.riskTier ?? "team"}
          hint="Business-critical means work stops, or data leaks, if it fails"
        >
          {RISK_TIERS.map((t) => (
            <option key={t} value={t}>
              {TIER_LABEL[t]}
            </option>
          ))}
        </SelectField>
        <TextField
          label="Web address"
          type="url"
          inputMode="url"
          placeholder="https://"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          error={errorFor("deployedUrl")}
        />
        <TextField label="Deployed on" name="deployedAt" type="date" defaultValue={app?.deployedAt ?? ""} />
      </div>
      {url.trim() && urlChanged && (
        <label className="flex min-h-11 items-start gap-3">
          <input type="checkbox" name="urlAuthorized" required className="mt-0.5 size-5 shrink-0 accent-(--primary)" />
          <span>
            I'm allowed to have this address checked.
            <span className="small muted block">Palouse will only make ordinary page requests to it.</span>
          </span>
        </label>
      )}
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 font-medium">Data it touches</legend>
        {sources.map((s, i) => (
          <div key={s.key} className="flex flex-wrap gap-2">
            <input
              className="input flex-[2_1_180px]"
              aria-label={`Data source ${i + 1}`}
              placeholder="NetSuite, customer list"
              maxLength={120}
              value={s.name}
              onChange={(e) => edit(s.key, { name: e.target.value })}
            />
            <select
              className="input flex-[1_1_130px]"
              aria-label={`How sensitive is data source ${i + 1}`}
              value={s.classification}
              onChange={(e) => edit(s.key, { classification: e.target.value as Classification })}
            >
              {CLASSIFICATIONS.map((c) => (
                <option key={c} value={c}>
                  {CLASS_LABEL[c]}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              onClick={() => setSources((all) => all.filter((x) => x.key !== s.key))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn self-start"
          onClick={() => setSources((all) => [...all, { name: "", classification: "internal", key: Date.now() }])}
        >
          Add data
        </button>
      </fieldset>
      {error && !errorFor("name") && !errorFor("deployedUrl") && <Alert>{error.message}</Alert>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {app ? "Save" : "Add app"}
        </button>
        {app ? (
          <Link to="/apps/$id" params={{ id: app.id }} className="btn">
            Cancel
          </Link>
        ) : (
          <Link to="/" className="btn">
            Cancel
          </Link>
        )}
      </div>
    </form>
  );
}
