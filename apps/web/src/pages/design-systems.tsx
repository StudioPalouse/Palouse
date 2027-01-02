import {
  CONTRAST_MIN,
  contrastProblems,
  type DesignChanges,
  type DesignImage,
  type DesignSystem,
  type DesignSystemContent,
  type DesignSystemPage,
  type DesignToken,
  designChanges,
  designSystemText,
  isUnchanged,
  TOKEN_TYPES,
  type TokenType,
} from "@palouse/schemas";
import { Alert, Icon, Loading, SelectField, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { formatMoment, plural } from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { address } from "../logo.tsx";

export const refreshDesignSystems = () => queryClient.invalidateQueries({ queryKey: queries.designSystems.queryKey });

export const TYPE_LABEL: Record<TokenType, string> = {
  color: "Colors",
  size: "Sizes",
  font: "Fonts",
  weight: "Font weights",
  duration: "Durations",
  number: "Numbers",
};
const mono = "font-(family-name:--font-mono) text-[13px] [overflow-wrap:anywhere]";

export function DesignSystems() {
  const { org } = useMe();
  const { data: list } = useSuspenseQuery(queries.designSystems);
  const isAdmin = org.role === "admin";
  return (
    <>
      <PageHeader title="Design systems" sub="How apps should look, for people and their coding agents.">
        {isAdmin && (
          <Link to="/design-systems/new" className="btn btn-primary">
            <Icon name="plus" />
            Add design system
          </Link>
        )}
      </PageHeader>
      {list.length === 0 ? (
        <p className="card p-5">
          {isAdmin
            ? "No design system yet. Add one, and coding agents get its colors, sizes and rules before they build."
            : "No design system yet. An admin can add one."}
        </p>
      ) : (
        <ul className="card overflow-hidden" aria-label="Design systems">
          {list.map((d) => (
            <li key={d.id} className="border-b border-(--line) last:border-0">
              <Link to="/design-systems/$id" params={{ id: d.id }} className="finding-row">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold [overflow-wrap:anywhere]">{d.name}</span>
                  <span className="small muted">{about(d)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const about = (d: DesignSystem) =>
  [
    d.version === null ? "Not published yet" : `Version ${d.version}, ${plural(d.tokens, "token")}`,
    d.isDefault && "the default",
    d.teams.length > 0 && `chosen by ${plural(d.teams.length, "team")}`,
    d.version !== null && d.hasDraft && "has a draft",
  ]
    .filter(Boolean)
    .join(", ");

export function NewDesignSystem() {
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (form: FormData) =>
      api.createDesignSystem({
        name: String(form.get("name")),
        start: form.get("start") === "empty" ? "empty" : "starter",
      }),
    onSuccess: async ({ id }) => {
      await refreshDesignSystems();
      await navigate({ to: "/design-systems/$id", params: { id } });
    },
  });
  return (
    <>
      <PageHeader
        back={<Back to="/design-systems">Design systems</Back>}
        title="Add a design system"
        sub="It starts as a draft. Nobody builds with it until you publish it."
      />
      <form
        className="card flex max-w-[560px] flex-col items-start gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate(new FormData(e.currentTarget));
        }}
      >
        <div className="flex w-full flex-col gap-4">
          <TextField label="Name" name="name" maxLength={80} autoComplete="off" required />
          <SelectField
            label="Start with"
            name="start"
            hint="The starter set has neutral colors for light and dark, sizes, ten rules and ten components in words. Change whatever you like."
          >
            <option value="starter">A starter set</option>
            <option value="empty">Nothing</option>
          </SelectField>
        </div>
        {create.error && <Alert>{create.error.message}</Alert>}
        <button type="submit" className="btn btn-primary" disabled={create.isPending}>
          Add design system
        </button>
      </form>
    </>
  );
}

export function DesignSystemDetail() {
  const { id } = useParams({ from: "/shell/design-systems/$id" });
  const { org } = useMe();
  const { data: d } = useSuspenseQuery(queries.designSystem(id));
  const isAdmin = org.role === "admin";
  const [now] = d.versions;
  const shown = d.content ?? d.draft?.content;
  return (
    <>
      <PageHeader
        back={<Back to="/design-systems">Design systems</Back>}
        title={d.name}
        sub={
          now
            ? `Version ${now.version}. ${published(now)}${d.isDefault ? " This is the default." : ""}`
            : "Not published yet. Only admins can see it."
        }
      >
        {isAdmin && (
          <Link
            // A new button, and not one that fades from one look to the other.
            key={d.draft ? "draft" : "live"}
            to="/design-systems/$id/edit"
            params={{ id }}
            className={`btn max-lg:hidden ${d.draft ? "" : "btn-primary"}`}
          >
            {d.draft ? "Edit the draft" : "Edit"}
          </Link>
        )}
      </PageHeader>
      {isAdmin && (
        <p className="card max-w-[70ch] p-5 lg:hidden">
          Editing needs a larger screen. Here you can read it, publish a draft and go back to an earlier version.
        </p>
      )}
      {d.draft && <Draft key={d.draft.revision} page={d} draft={d.draft} />}
      {shown && <Content id={id} content={shown} />}
      {d.version !== null && <UsedBy page={d} />}
      {d.version !== null && d.content && (
        <details className="card overflow-hidden">
          <summary className="cursor-pointer px-5 py-3 font-semibold">What a coding agent gets</summary>
          <pre className="m-0 border-t border-(--line) bg-(--sunken) px-5 py-4 font-(family-name:--font-mono) text-[13px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {designSystemText({ ...d, version: d.version, newest: d.version, content: d.content })}
          </pre>
        </details>
      )}
      <Versions page={d} />
      {isAdmin && <Manage page={d} />}
    </>
  );
}

const published = (v: { publishedBy: string; publishedAt: string }) =>
  `Published by ${v.publishedBy} on ${formatMoment(v.publishedAt)}.`;

/** What an admin is working on, what it would change, and publishing it. */
function Draft({ page: d, draft }: { page: DesignSystemPage; draft: NonNullable<DesignSystemPage["draft"]> }) {
  const next = (d.version ?? 0) + 1;
  const changes = designChanges(d.content, draft.content);
  const same = isUnchanged(changes);
  const publish = useMutation({
    mutationFn: (note: string) => api.publishDesignSystem(d.id, { revision: draft.revision, note }),
    onSettled: refreshDesignSystems,
  });
  const discard = useMutation({ mutationFn: () => api.discardDesignDraft(d.id), onSettled: refreshDesignSystems });
  const error = publish.error ?? discard.error;
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="design-draft">
      <div>
        <h2 id="design-draft">Draft of version {next}</h2>
        <p className="small muted">
          Saved by {draft.savedBy} on {formatMoment(draft.savedAt)}. Until you publish it, nothing changes.
        </p>
      </div>
      {d.version !== null && (same ? <p>It's the same as the published version.</p> : <Changes changes={changes} />)}
      <Contrast content={draft.content} />
      <form
        className="flex max-w-[560px] flex-col items-start gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          publish.mutate(String(new FormData(e.currentTarget).get("note") ?? ""));
        }}
      >
        {!same && (
          <div className="w-full">
            <TextField
              label="What changed, and why?"
              name="note"
              maxLength={300}
              hint="You can leave this empty. Everyone in your organization can read it."
            />
          </div>
        )}
        {error && <Alert>{error.message}</Alert>}
        <div className="flex flex-wrap gap-2">
          {!same && (
            <button type="submit" className="btn btn-primary" disabled={publish.isPending || discard.isPending}>
              Publish version {next}
            </button>
          )}
          {d.version !== null && (
            <button
              type="button"
              className="btn"
              disabled={publish.isPending || discard.isPending}
              onClick={() => discard.mutate()}
            >
              Discard draft
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

const valuesOf = (t: DesignToken) => (t.dark === null ? t.value : `${t.value}, dark ${t.dark}`);
const KIND_LABEL = { added: "Added", changed: "Changed", removed: "Removed" };
function Changes({ changes: c }: { changes: DesignChanges }) {
  const more = (b: DesignToken, a: DesignToken) =>
    [
      b.type !== a.type && "Its kind changed.",
      b.purpose !== a.purpose && (a.purpose ? `Now for: ${a.purpose}` : "What it's for was taken out."),
      b.on.join() !== a.on.join() && (a.on.length ? `Now goes on ${a.on.join(", ")}.` : "Goes on no color now."),
    ]
      .filter(Boolean)
      .join(" ");
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">What publishing changes</h3>
      <ul className="flex flex-col gap-1.5" aria-label="Changes">
        {c.changed.map(({ before: b, after: a }) => (
          <li key={a.name} className="[overflow-wrap:anywhere]">
            <strong className="font-semibold">Changed</strong> <code className={mono}>{a.name}</code>
            {valuesOf(b) !== valuesOf(a) && ` from ${valuesOf(b)} to ${valuesOf(a)}`}. {more(b, a)}
          </li>
        ))}
        {c.added.map((t) => (
          <li key={t.name} className="[overflow-wrap:anywhere]">
            <strong className="font-semibold">Added</strong> <code className={mono}>{t.name}</code>, {valuesOf(t)}
          </li>
        ))}
        {c.removed.map((t) => (
          <li key={t.name} className="[overflow-wrap:anywhere]">
            <strong className="font-semibold">Removed</strong> <code className={mono}>{t.name}</code>
          </li>
        ))}
        {(["added", "changed", "removed"] as const).flatMap((kind) =>
          c.images[kind].map((i) => (
            <li key={`${i.name} ${i.theme}`} className="[overflow-wrap:anywhere]">
              <strong className="font-semibold">{KIND_LABEL[kind]}</strong> the file {i.name}
              {i.theme !== "any" && `, ${THEME_LABEL[i.theme].toLowerCase()}`}
            </li>
          )),
        )}
        {(["added", "changed", "removed"] as const).flatMap((kind) =>
          c.components[kind].map((name) => (
            <li key={`component ${name}`} className="[overflow-wrap:anywhere]">
              <strong className="font-semibold">{KIND_LABEL[kind]}</strong> the component {name}
            </li>
          )),
        )}
        {c.rules && (
          <li>
            <strong className="font-semibold">Changed</strong> the usage rules
          </li>
        )}
      </ul>
    </div>
  );
}

/** Text that's hard to read. It's advice, because a company may have a reason. */
export function Contrast({ content }: { content: DesignSystemContent }) {
  const problems = contrastProblems(content.tokens);
  if (!problems.length) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="font-semibold">Hard to read</h3>
      <p>Text needs a contrast of at least {CONTRAST_MIN} to 1 with what's behind it.</p>
      <ul className="ml-4 flex list-disc flex-col gap-1" aria-label="Hard to read">
        {problems.map((p) => (
          <li key={`${p.text} ${p.on} ${p.theme}`} className="[overflow-wrap:anywhere]">
            {p.text} on {p.on} has {p.ratio} to 1 in the {p.theme} theme
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A color as it is. The line around it keeps one that's close to the page's own visible. */
const Swatch = ({ value, label }: { value: string; label: string }) => (
  <span className="flex min-w-0 flex-1 flex-col gap-1">
    <span
      aria-hidden="true"
      className="block h-10 rounded-(--radius-control) border border-(--line)"
      style={{ backgroundColor: value }}
    />
    <span className="small">
      <span className="muted">{label}</span> <code className={mono}>{value}</code>
    </span>
  </span>
);

export const THEME_LABEL = { any: "Any theme", light: "For the light theme", dark: "For the dark theme" };
const fileAddress = (systemId: string, fileId: string) => address(`/design-systems/${systemId}/files/${fileId}`, {});
/** On the kind of background that it's made for. Its name is beside it. */
export const Picture = ({ systemId, image }: { systemId: string; image: Pick<DesignImage, "id" | "theme"> }) => (
  <span
    className={`flex h-20 w-full items-center justify-center overflow-hidden rounded-(--radius-control) border border-(--line) p-2 ${image.theme === "dark" ? "night" : "logo-tile"}`}
  >
    <img src={fileAddress(systemId, image.id)} alt="" loading="lazy" className="max-h-full max-w-full object-contain" />
  </span>
);

function Content({ id, content: { tokens, rules, images, components } }: { id: string; content: DesignSystemContent }) {
  const of = (type: TokenType) => tokens.filter((t) => t.type === type);
  return (
    <>
      {rules && (
        <section className="card flex flex-col gap-3 p-5">
          <h2>Usage rules</h2>
          <p className="max-w-[72ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{rules}</p>
        </section>
      )}
      {images.length > 0 && (
        <section className="card flex flex-col gap-4 p-5" aria-label="Logos and icons">
          <h2>Logos and icons</h2>
          <ul className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-3">
            {images.map((i) => (
              <li key={`${i.name} ${i.theme}`} className="flex min-w-0 flex-col gap-1.5">
                <Picture systemId={id} image={i} />
                <a
                  href={fileAddress(id, i.id)}
                  download={i.name}
                  className="inline-flex min-h-6 items-center font-semibold [overflow-wrap:anywhere]"
                >
                  {i.name}
                </a>
                {i.theme !== "any" && <span className="small muted">{THEME_LABEL[i.theme]}</span>}
                {i.purpose && <span className="small [overflow-wrap:anywhere]">{i.purpose}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {components.length > 0 && (
        <section className="card flex flex-col gap-4 p-5" aria-label="Components">
          <h2>Components</h2>
          <ul className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
            {components.map((c) => (
              <li key={c.name} className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
                <h3 className="font-semibold">{c.name}</h3>
                <p>{c.purpose}</p>
                {c.avoid && (
                  <p>
                    <strong className="font-semibold">When not to use it:</strong> {c.avoid}
                  </p>
                )}
                {c.replaces && (
                  <p className="small muted">
                    Instead of a plain <code className={mono}>{c.replaces}</code>
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {TOKEN_TYPES.filter((type) => of(type).length > 0).map((type) => (
        <section key={type} className="card flex flex-col gap-4 p-5" aria-label={TYPE_LABEL[type]}>
          <h2>{TYPE_LABEL[type]}</h2>
          {type === "color" ? (
            <ul className="grid gap-x-6 gap-y-5 sm:grid-cols-2 xl:grid-cols-3">
              {of(type).map((t) => (
                <li key={t.name} className="flex min-w-0 flex-col gap-1.5">
                  <code className={`font-semibold ${mono}`}>{t.name}</code>
                  <span className="flex gap-3">
                    <Swatch value={t.value} label={t.dark === null ? "Both" : "Light"} />
                    {t.dark !== null && <Swatch value={t.dark} label="Dark" />}
                  </span>
                  {t.purpose && <span className="small [overflow-wrap:anywhere]">{t.purpose}</span>}
                  {t.on.length > 0 && (
                    <span className="small muted [overflow-wrap:anywhere]">Goes on {t.on.join(", ")}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {of(type).map((t) => (
                <li key={t.name} className="min-w-0 [overflow-wrap:anywhere]">
                  <code className={`font-semibold ${mono}`}>{t.name}</code> <code className={mono}>{valuesOf(t)}</code>
                  {t.purpose && <span className="small block">{t.purpose}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </>
  );
}

function UsedBy({ page: d }: { page: DesignSystemPage }) {
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="used-by">
      <h2 id="used-by">Who builds with it</h2>
      {d.isDefault && <p>It's the default, so every team that didn't get another one, and apps without a team.</p>}
      {!d.isDefault && !d.teams.length && <p>Nobody yet. An admin can choose it on a team's page.</p>}
      {d.teams.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="Teams">
          {d.teams.map((t) => (
            <li key={t.id} className="[overflow-wrap:anywhere]">
              <Link to="/teams/$id" params={{ id: t.id }} className="inline-flex min-h-6 items-center font-semibold">
                {t.name}
              </Link>{" "}
              {t.pinned === null
                ? "follows the newest version"
                : t.pinned === d.version
                  ? `stays on version ${t.pinned}, which is the newest`
                  : `stays on version ${t.pinned}. It's behind.`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const Versions = ({ page: d }: { page: DesignSystemPage }) =>
  d.versions.length > 0 && (
    <section className="card overflow-hidden" aria-labelledby="versions">
      <h2 id="versions" className="border-b border-(--line) px-4 py-3">
        Versions
      </h2>
      <ul>
        {d.versions.map((v) => (
          <li key={v.version} className="border-b border-(--line) last:border-0">
            <Link
              to="/design-systems/$id/versions/$version"
              params={{ id: d.id, version: String(v.version) }}
              className="finding-row"
            >
              <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
                <span className="font-semibold">
                  Version {v.version}
                  {v.version === d.version && ", live"}
                </span>
                {v.note && <span>{v.note}</span>}
                <span className="small muted">{published(v)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );

function Manage({ page: d }: { page: DesignSystemPage }) {
  const navigate = useNavigate();
  const [sure, setSure] = useState(false);
  const update = useMutation({
    mutationFn: (input: { name: string } | { isDefault: true }) => api.updateDesignSystem(d.id, input),
    onSuccess: refreshDesignSystems,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteDesignSystem(d.id),
    onSuccess: async () => {
      await navigate({ to: "/design-systems" });
      queryClient.removeQueries({ queryKey: queries.designSystem(d.id).queryKey });
      await refreshDesignSystems();
    },
  });
  const error = update.error ?? remove.error;
  return (
    <section className="card flex max-w-[560px] flex-col items-start gap-4 p-5">
      <h2>Settings</h2>
      <form
        className="flex w-full flex-col items-start gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({ name: String(new FormData(e.currentTarget).get("name")) });
        }}
      >
        <div className="w-full">
          <TextField label="Name" name="name" defaultValue={d.name} maxLength={80} autoComplete="off" required />
        </div>
        <button type="submit" className="btn" disabled={update.isPending}>
          Rename
        </button>
      </form>
      {error && <Alert>{error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        {!d.isDefault && d.version !== null && (
          <button
            type="button"
            className="btn"
            disabled={update.isPending}
            onClick={() => update.mutate({ isDefault: true })}
          >
            Make it the default
          </button>
        )}
        {sure ? (
          <>
            <button type="button" className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete for everyone
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSure(false);
                remove.reset();
              }}
            >
              Keep it
            </button>
          </>
        ) : (
          <button type="button" className="btn danger" onClick={() => setSure(true)}>
            Delete
          </button>
        )}
      </div>
      {sure && <p>Teams that chose it get the default again. This can't be undone.</p>}
    </section>
  );
}

export function DesignSystemOldVersion() {
  const { id, version } = useParams({ from: "/shell/design-systems/$id/versions/$version" });
  const { org } = useMe();
  const navigate = useNavigate();
  const { data: d } = useSuspenseQuery(queries.designSystem(id));
  const { data: v, error } = useQuery(queries.designSystemVersion(id, version));
  const back = useMutation({
    mutationFn: (content: DesignSystemContent) =>
      api.saveDesignDraft(id, { content, revision: d.draft?.revision ?? null }),
    onSuccess: async () => {
      await refreshDesignSystems();
      await navigate({ to: "/design-systems/$id", params: { id } });
    },
    onError: refreshDesignSystems,
  });
  const isLive = v?.version === d.version;
  const changes = v && !isLive ? designChanges(d.content, v.content) : null;
  return (
    <>
      <PageHeader
        back={
          <Back to="/design-systems/$id" params={{ id }}>
            {d.name}
          </Back>
        }
        title={`Version ${version}`}
        sub={v ? `${published(v)}${isLive ? " This is the live version." : ""}` : ""}
      >
        {v && org.role === "admin" && changes && !isUnchanged(changes) && (
          <button type="button" className="btn" disabled={back.isPending} onClick={() => back.mutate(v.content)}>
            {d.draft ? "Replace the draft with this" : "Go back to this version"}
          </button>
        )}
      </PageHeader>
      {(error ?? back.error) && <Alert>{(error ?? back.error)?.message}</Alert>}
      {!v && !error && <Loading />}
      {v?.note && <p className="card max-w-[70ch] p-5 [overflow-wrap:anywhere]">{v.note}</p>}
      {changes && !isUnchanged(changes) && (
        <section className="card flex flex-col gap-2 p-5" aria-label="Compared with the live version">
          <p>Compared with the live version, going back would change this. It makes a draft first.</p>
          <Changes changes={changes} />
        </section>
      )}
      {v && <Content id={id} content={v.content} />}
    </>
  );
}

/** On a team's page: what its apps are built with. */
export function TeamDesignSystem({ teamId }: { teamId: string }) {
  const { org } = useMe();
  const { data: list } = useQuery(queries.designSystems);
  const save = useMutation({
    mutationFn: (input: { designSystemId: string | null; version: number | null }) =>
      api.setTeamDesignSystem(teamId, input),
    onSettled: refreshDesignSystems,
  });
  const ready = list?.filter((d) => d.version !== null) ?? [];
  if (!ready.length) return null;
  const standard = ready.find((d) => d.isDefault);
  const chosen = ready.find((d) => d.teams.some((t) => t.id === teamId));
  const pinned = chosen?.teams.find((t) => t.id === teamId)?.pinned ?? null;
  const inUse = chosen ?? standard;
  return (
    <section className="card flex flex-col gap-4 p-5" aria-labelledby="team-design">
      <div>
        <h2 id="team-design">Design system</h2>
        <p className="[overflow-wrap:anywhere]">
          {inUse ? (
            <>
              This team's apps are built with{" "}
              <Link to="/design-systems/$id" params={{ id: inUse.id }} className="underline">
                {inUse.name}
              </Link>
              , version {pinned ?? inUse.version}.
              {pinned !== null && pinned !== inUse.version && ` Version ${inUse.version} is the newest.`}
            </>
          ) : (
            "This team has none, because there's no default yet."
          )}
        </p>
      </div>
      {org.role === "admin" && (
        <div className="flex flex-col gap-4 sm:max-w-[360px]">
          <SelectField
            label="Which one"
            value={chosen?.id ?? ""}
            disabled={save.isPending}
            onChange={(e) => save.mutate({ designSystemId: e.target.value || null, version: null })}
          >
            <option value="">The default{standard ? ` (${standard.name})` : ""}</option>
            {ready.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </SelectField>
          {chosen && (
            <SelectField
              label="Version"
              value={pinned ?? ""}
              disabled={save.isPending}
              onChange={(e) => save.mutate({ designSystemId: chosen.id, version: Number(e.target.value) || null })}
            >
              <option value="">Follow the newest</option>
              {Array.from({ length: chosen.version ?? 0 }, (_, i) => (chosen.version ?? 0) - i).map((n) => (
                <option key={n} value={n}>
                  Stay on version {n}
                </option>
              ))}
            </SelectField>
          )}
          {save.error && <Alert>{save.error.message}</Alert>}
        </div>
      )}
    </section>
  );
}
