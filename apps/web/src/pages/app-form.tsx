import {
  type App,
  type AppRequest,
  type AppSystemInput,
  type Artifact,
  BUILDER_TOOLS,
  type BuilderTool,
  CLASSIFICATIONS,
  type Classification,
  type CreateAppInput,
  type Inspection,
  RISK_TIERS,
  type RiskTier,
  systemKey,
} from "@palouse/schemas";
import { Alert, Loading, RequiredNote, SelectField, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ApiError, api, queries, queryClient } from "../api.ts";
import { CLASS_LABEL, plural, TIER_LABEL } from "../format.ts";
import { Back, PageHeader } from "../layout.tsx";

const NEW = "new";
const SUGGESTED = "suggested";

/** The request in the address, when someone adds the app they asked for. */
export function useRequest() {
  const { request: id = "" } = useSearch({ strict: false }) as { request?: string };
  const { data, error } = useQuery({ ...queries.request(id), enabled: !!id });
  return { request: data, loading: !!id && !data && !error, error };
}

export function ForRequest({ request, error }: { request: AppRequest | undefined; error: Error | null }) {
  if (error) return <Alert>{error.message}</Alert>;
  if (!request) return null;
  return (
    <p className="px-1">
      This is for the request{" "}
      <Link to="/apps/requests/$id" params={{ id: request.id }} className="underline">
        {request.name}
      </Link>
      . Palouse fills in what it said.
    </p>
  );
}

/** The artifact in the address, when it's being registered as an app. */
function useArtifact() {
  const { artifact: id = "" } = useSearch({ strict: false }) as { artifact?: string };
  const { data, error } = useQuery({ ...queries.artifact(id), enabled: !!id });
  return { artifact: data, loading: !!id && !data && !error, error };
}

export function NewAppByHand() {
  const { request, loading, error } = useRequest();
  const from = useArtifact();
  return (
    <>
      <PageHeader
        back={<Back to="/apps">Apps</Back>}
        title="Add an app by hand"
        sub="For apps that have no repo, like Power Apps or Retool."
      />
      <ForRequest request={request} error={error} />
      {from.error && <Alert>{from.error.message}</Alert>}
      {from.artifact && (
        <p className="px-1">
          This registers the artifact{" "}
          <Link to="/artifacts/$id" params={{ id: from.artifact.id }} className="underline">
            {from.artifact.name}
          </Link>{" "}
          as an app. Palouse fills in what it knows.
        </p>
      )}
      {loading || from.loading ? <Loading /> : <AppForm request={request} artifact={from.artifact} />}
    </>
  );
}

export function EditApp() {
  const { id } = useParams({ from: "/shell/apps/$id/edit" });
  const { data: app } = useSuspenseQuery(queries.app(id));
  return (
    <>
      <PageHeader
        back={<Back to="/apps">Apps</Back>}
        title={`Edit ${app.name}`}
        sub="Every change goes in the activity log."
      />
      <AppForm app={app} />
    </>
  );
}

type SystemRow = { key: number; name: string; classification: Classification | ""; evidence: string[] };

/** What's already recorded, plus anything new that the code shows. */
function startingSystems(app?: App, inspection?: Inspection, request?: AppRequest, artifact?: Artifact): SystemRow[] {
  const recorded = app?.systems ?? request?.systems.map((s) => ({ ...s, evidence: [] })) ?? [];
  if (artifact) return [{ key: 0, name: artifact.system.name, classification: "", evidence: [] }];
  const known = new Set(recorded.map((s) => systemKey(s.name)));
  const added = (inspection?.detected.systems ?? []).filter((s) => !known.has(systemKey(s.name)));
  return [...recorded, ...added.map((s) => ({ ...s, classification: "" as const }))].map(
    ({ name, classification, evidence }, key) => ({ key, name, classification, evidence }),
  );
}
export const rowsFrom = (systems: AppSystemInput[]): SystemRow[] =>
  systems.map((s, key) => ({ ...s, key, evidence: [] }));
/** The rows that are filled in. */
export const systemsIn = (rows: SystemRow[]): AppSystemInput[] =>
  rows.flatMap(({ name, classification }) =>
    name.trim() && classification ? [{ name: name.trim(), classification }] : [],
  );
const foundIn = (evidence: string[] | undefined) => (evidence?.length ? `Found: ${evidence.join(", ")}` : undefined);

/** Fills in what reading the repo found, without replacing anything a person already entered. */
export function AppForm({
  app,
  inspection,
  request,
  artifact,
}: {
  app?: App;
  inspection?: Inspection;
  /** The accepted request that this app is for. */
  request?: AppRequest | undefined;
  /** The artifact that this app was listed as. */
  artifact?: Artifact | undefined;
}) {
  const navigate = useNavigate();
  const { data: people } = useSuspenseQuery(queries.people);
  const { data: teams } = useSuspenseQuery(queries.teams);
  const found = inspection?.detected;
  const suggested = app?.owner || request?.owner ? null : inspection?.suggestedOwner;
  const [owner, setOwner] = useState(
    app?.owner?.id ?? request?.owner?.id ?? artifact?.owner?.id ?? suggested?.id ?? "",
  );
  const [team, setTeam] = useState(app?.team?.id ?? "");
  const [url, setUrl] = useState(app?.deployedUrl ?? artifact?.url ?? found?.deployedUrl?.value ?? "");
  const [systems, setSystems] = useState(() => startingSystems(app, inspection, request, artifact));
  const builder = app && app.builderTool !== "unknown" ? app.builderTool : (found?.builder.value ?? "unknown");
  const urlChanged = url.trim() !== (app?.deployedUrl ?? "");

  const save = useMutation({
    mutationFn: async (form: FormData) => {
      const text = (name: string) => String(form.get(name) ?? "").trim();
      // Create a new owner or team first, and keep it selected in case saving the app fails.
      let ownerId = owner;
      if (owner === NEW || owner === SUGGESTED) {
        const name = owner === NEW ? text("newOwner") : (suggested?.name ?? "");
        ownerId = (await api.createPerson({ name })).id;
        await queryClient.invalidateQueries({ queryKey: ["people"] });
        setOwner(ownerId);
      }
      let teamId = team;
      if (team === NEW) {
        teamId = (await api.createTeam({ name: text("newTeam") })).id;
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
        systems: systemsIn(systems),
        ...(inspection ? { inspectionId: inspection.id } : {}),
        ...(request ? { requestId: request.id } : {}),
        ...(artifact ? { artifactId: artifact.id } : {}),
        ...(!app || urlChanged ? { deployedUrl: url.trim() || null } : {}),
        ...(form.get("urlAuthorized") ? { urlAuthorized: true } : {}),
      };
      return app ? api.updateApp(app.id, input) : api.createApp(input);
    },
    onSuccess: async (saved) => {
      await Promise.all(
        ["apps", "systems", "requests", "artifacts"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
      await navigate({ to: "/apps/$id", params: { id: saved.id } });
    },
  });
  const error = save.error;
  const errorFor = (field: string) => (error instanceof ApiError && error.field === field ? error.message : undefined);

  return (
    <form
      className="card marks-required flex max-w-[760px] flex-col gap-5 p-5"
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <RequiredNote />
      <TextField
        label="Name"
        name="name"
        defaultValue={app?.name ?? request?.name ?? artifact?.name ?? found?.name}
        maxLength={120}
        required
        error={errorFor("name")}
      />
      <TextField
        label="What it does"
        name="description"
        defaultValue={app?.description || request?.purpose || artifact?.description.slice(0, 500) || found?.description}
        maxLength={500}
        placeholder="Matches carrier invoices to loads"
      />
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField
          label="Owner"
          hint={
            suggested
              ? `${suggested.name} made ${suggested.commits} of the last ${plural(suggested.of, "commit")}`
              : "Who answers for this app"
          }
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        >
          <option value="">No owner yet</option>
          {people
            .filter((p) => p.access !== "left" || p.id === app?.owner?.id)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.access === "left" ? `${p.name} (has left)` : p.name}
              </option>
            ))}
          {suggested && !suggested.id && <option value={SUGGESTED}>Add {suggested.name}</option>}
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
        <SelectField
          label="Built with"
          name="builderTool"
          defaultValue={builder}
          hint={found && builder === found.builder.value ? foundIn(found.builder.evidence) : undefined}
        >
          {Object.entries(BUILDER_TOOLS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Risk tier"
          name="riskTier"
          defaultValue={app?.riskTier ?? request?.riskTier ?? ""}
          required
          hint="Business-critical means work stops, or data leaks, if it fails"
        >
          {!app && (
            <option value="" disabled>
              Choose one
            </option>
          )}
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
          hint={url && url === found?.deployedUrl?.value ? foundIn(found.deployedUrl.evidence) : undefined}
          error={errorFor("deployedUrl")}
        />
        <TextField label="Deployed on" name="deployedAt" type="date" defaultValue={app?.deployedAt ?? ""} />
      </div>
      {url.trim() && urlChanged && (
        <label className="flex min-h-11 items-start gap-3">
          <input type="checkbox" name="urlAuthorized" required className="mt-0.5 size-5 shrink-0 accent-(--primary)" />
          <span>
            <span data-required="">I'm allowed to have this address checked.</span>
            <span className="small muted block">
              When someone asks for a check, Palouse opens the page and its scripts like a visitor would, then looks
              again every week.
            </span>
          </span>
        </label>
      )}
      <SystemsField
        legend="Systems it uses"
        hint={
          inspection
            ? "Check what Palouse found, add anything it missed, and say how sensitive the data is."
            : "Databases, business systems and services it connects to, and how sensitive the data is."
        }
        systems={systems}
        onChange={setSystems}
      />
      {error && !errorFor("name") && !errorFor("deployedUrl") && <Alert>{error.message}</Alert>}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {app ? "Save" : "Add app"}
        </button>
        {app ? (
          <Link to="/apps/$id" params={{ id: app.id }} className="btn">
            Cancel
          </Link>
        ) : artifact ? (
          <Link to="/artifacts/$id" params={{ id: artifact.id }} className="btn">
            Cancel
          </Link>
        ) : (
          <Link to="/apps" className="btn">
            Cancel
          </Link>
        )}
      </div>
    </form>
  );
}

/** The systems an app connects to, one row each. */
export function SystemsField({
  legend,
  hint,
  systems,
  onChange,
}: {
  legend: string;
  hint: string;
  systems: SystemRow[];
  onChange: (change: (all: SystemRow[]) => SystemRow[]) => void;
}) {
  const { data: knownSystems } = useSuspenseQuery(queries.systems);
  const edit = (key: number, change: Partial<SystemRow>) =>
    onChange((all) => all.map((s) => (s.key === key ? { ...s, ...change } : s)));
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-medium">{legend}</legend>
      <p className="small muted mb-1">{hint}</p>
      <datalist id="known-systems">
        {knownSystems.map((s) => (
          <option key={s.id} value={s.name} />
        ))}
      </datalist>
      {systems.map((s, i) => (
        <div key={s.key} className="flex flex-wrap gap-2">
          <input
            className="input flex-[2_1_180px]"
            aria-label={`System ${i + 1}`}
            placeholder="NetSuite"
            list="known-systems"
            maxLength={120}
            value={s.name}
            onChange={(e) => edit(s.key, { name: e.target.value })}
          />
          <select
            className="input flex-[1_1_130px]"
            aria-label={`How sensitive is the data in ${s.name || `system ${i + 1}`}`}
            value={s.classification}
            required={!!s.name.trim()}
            onChange={(e) => edit(s.key, { classification: e.target.value as Classification })}
          >
            <option value="" disabled>
              {s.name.trim() ? "How sensitive? *" : "How sensitive?"}
            </option>
            {CLASSIFICATIONS.map((c) => (
              <option key={c} value={c}>
                {CLASS_LABEL[c]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            aria-label={`Remove ${s.name || `system ${i + 1}`}`}
            onClick={() => onChange((all) => all.filter((x) => x.key !== s.key))}
          >
            Remove
          </button>
          {s.evidence.length > 0 && (
            <p className="small muted basis-full [overflow-wrap:anywhere]">{foundIn(s.evidence)}</p>
          )}
        </div>
      ))}
      <button
        type="button"
        className="btn self-start"
        onClick={() => onChange((all) => [...all, { name: "", classification: "", evidence: [], key: Date.now() }])}
      >
        Add system
      </button>
    </fieldset>
  );
}
