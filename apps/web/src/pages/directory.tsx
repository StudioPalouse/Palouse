import type {
  ArtifactRef,
  Person,
  PersonAccess,
  PersonDetail,
  PersonRef,
  Role,
  TeamDetail,
  UseCaseRef,
} from "@palouse/schemas";
import { Alert, Icon, RequiredNote, SelectField, TextArea, TextField } from "@palouse/ui";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate, useParams } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import {
  ARTIFACT_STATUS_LABEL,
  ARTIFACT_TYPE_LABEL,
  KIND_PATH,
  OWNER_LABEL,
  plural,
  REVIEW_LABEL,
  USE_CASE_STATUS_LABEL,
} from "../format.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { TeamDesignSystem } from "./design-systems.tsx";
import { Invited, PeopleParts, roleOptions } from "./people.tsx";

const ACCESS: Record<PersonAccess, string> = {
  member: "Can sign in",
  invited: "Invited, and hasn't joined yet",
  left: "Was removed, and can't sign in",
  none: "Can't sign in",
};

/** A list of records, each opening its own page. */
export function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="card overflow-hidden" aria-label={label}>
      {children}
    </ul>
  );
}
export function Row({
  name,
  about,
  end,
  ...link
}: LinkProps & { name: string; about?: string | undefined; end?: ReactNode }) {
  return (
    <li className="border-b border-(--line) last:border-0">
      <Link {...link} className="finding-row">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold [overflow-wrap:anywhere]">{name}</span>
          {about && <span className="small muted [overflow-wrap:anywhere]">{about}</span>}
        </span>
        {end}
      </Link>
    </li>
  );
}

/** A heading with a short list of links under it, or a line that says there's nothing. */
export function Linked({
  title,
  empty,
  action,
  children,
}: {
  title: string;
  empty: string;
  action?: ReactNode;
  children: ReactNode[];
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-3 px-1">
        <h2 className="flex-1">{title}</h2>
        {action}
      </div>
      {children.length ? <Rows label={title}>{children}</Rows> : <p className="card p-5">{empty}</p>}
    </section>
  );
}
export const artifactRow = (a: ArtifactRef) => (
  <Row
    key={a.id}
    to="/artifacts/$id"
    params={{ id: a.id }}
    name={a.name}
    about={[ARTIFACT_TYPE_LABEL[a.type], ARTIFACT_STATUS_LABEL[a.status], REVIEW_LABEL[a.review]]
      .filter(Boolean)
      .join(", ")}
  />
);
export const useCaseRow = (u: UseCaseRef) => (
  <Row
    key={u.id}
    to="/use-cases/$id"
    params={{ id: u.id }}
    name={u.name}
    about={[USE_CASE_STATUS_LABEL[u.status], REVIEW_LABEL[u.review]].filter(Boolean).join(", ")}
  />
);
const appRow = (a: PersonRef) => <Row key={a.id} to="/apps/$id" params={{ id: a.id }} name={a.name} />;
const personRow = (p: Person, withTeam = true) => (
  <Row
    key={p.id}
    to="/people/$id"
    params={{ id: p.id }}
    name={p.name}
    about={[p.title, withTeam && p.team?.name, p.email].filter(Boolean).join(", ")}
  />
);

export function Listing<T extends { id: string }>({
  items,
  what,
  text,
  row,
  empty,
}: {
  items: T[];
  what: string;
  /** What a search looks through. */
  text: (item: T) => string;
  row: (item: T) => ReactNode;
  empty: string;
}) {
  const [search, setSearch] = useState("");
  const shown = items.filter((i) => text(i).toLowerCase().includes(search.trim().toLowerCase()));
  if (!items.length) return <p className="card p-5">{empty}</p>;
  return (
    <>
      <input
        type="search"
        aria-label={`Search ${what}`}
        placeholder={`Search ${what}`}
        className="input sm:max-w-[280px]"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {shown.length ? (
        <Rows label={what.charAt(0).toUpperCase() + what.slice(1)}>{shown.map(row)}</Rows>
      ) : (
        <p className="card p-5">No {what} match that search.</p>
      )}
    </>
  );
}

const isAdmin = (org: { role: Role }) => org.role === "admin";

export function People() {
  const { org } = useMe();
  const { data: people } = useSuspenseQuery(queries.people);
  return (
    <>
      <PageHeader title="People" sub="Everyone who can own an app or a system. They don't all need to sign in.">
        {isAdmin(org) && (
          <Link to="/people/new" className="btn btn-primary">
            <Icon name="plus" />
            Add person
          </Link>
        )}
      </PageHeader>
      <PeopleParts />
      <Listing
        items={people}
        what="people"
        text={(p) => [p.name, p.email, p.title, p.team?.name].join(" ")}
        row={(p) => personRow(p)}
        empty="Nobody is listed yet."
      />
    </>
  );
}

/** Asks once more before deleting, and says what goes with it. */
export function DeleteRecord({
  name,
  about,
  remove,
  to,
}: {
  name: string;
  about: string;
  remove: () => Promise<unknown>;
  to: "/people" | "/teams" | "/systems" | "/services" | "/vendors" | "/use-cases" | "/artifacts" | "/incidents";
}) {
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const run = useMutation({
    mutationFn: remove,
    onSuccess: async () => {
      // The next page mustn't start from a list that still has it.
      queryClient.removeQueries({ type: "inactive" });
      await navigate({ to });
      // Read again when it's next needed. Doing it now could make this page ask for what's gone as it closes.
      await queryClient.invalidateQueries({ refetchType: "none" });
    },
  });
  return (
    <section className="card flex flex-col items-start gap-3 p-5">
      <h2>Delete {name}</h2>
      <p>{about}</p>
      {run.error && <Alert>{run.error.message}</Alert>}
      {asking ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn danger" disabled={run.isPending} onClick={() => run.mutate()}>
            Delete for everyone
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setAsking(false);
              run.reset();
            }}
          >
            Keep
          </button>
        </div>
      ) : (
        <button type="button" className="btn danger" onClick={() => setAsking(true)}>
          Delete
        </button>
      )}
    </section>
  );
}

export function PersonPage() {
  const { id } = useParams({ from: "/shell/people/$id" });
  const { org } = useMe();
  const { data: person } = useSuspenseQuery(queries.person(id));
  return (
    <>
      <PageHeader back={<Back to="/people">People</Back>} title={person.name} sub={person.title ?? "No job title yet."}>
        {isAdmin(org) && (
          <Link to="/people/$id/edit" params={{ id }} className="btn">
            Edit
          </Link>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Linked title="Systems they own" empty="They aren't named as an owner of any system.">
            {person.systems.map((s) => (
              <Row
                key={`${s.id}${s.kind}`}
                to={KIND_PATH[s.systemKind]}
                params={{ id: s.id }}
                name={s.name}
                about={OWNER_LABEL[s.kind]}
              />
            ))}
          </Linked>
          <Linked title="Apps they own" empty="They don't own any apps in use.">
            {person.apps.map(appRow)}
          </Linked>
          {person.artifacts && (
            <Linked title="Artifacts they own" empty="They don't own any flows, forms, bots or reports.">
              {person.artifacts.map(artifactRow)}
            </Linked>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <section className="card flex flex-col gap-3.5 p-5">
            <h2>About</h2>
            <dl className="facts">
              <dt>Email</dt>
              <dd>{person.email ? <a href={`mailto:${person.email}`}>{person.email}</a> : "Not set"}</dd>
              <dt>Team</dt>
              <dd>
                {person.team ? (
                  <Link to="/teams/$id" params={{ id: person.team.id }}>
                    {person.team.name}
                  </Link>
                ) : (
                  "Not set"
                )}
              </dd>
              <dt>Palouse</dt>
              <dd>
                {/* Only admins are told about invitations, so nobody else hears that someone has none. */}
                {ACCESS[person.access]}
              </dd>
            </dl>
          </section>
          {isAdmin(org) && person.access !== "member" && (
            <>
              <InvitePerson person={person} />
              <DeleteRecord
                name={person.name}
                about="They're taken off every list of owners too. This can't be undone."
                remove={() => api.deletePerson(id)}
                to="/people"
              />
            </>
          )}
        </aside>
      </div>
    </>
  );
}

/** For someone who's listed and can't sign in yet. When they join, they get what's already in their name. */
function InvitePerson({ person }: { person: PersonDetail }) {
  const invite = useMutation({
    mutationFn: (form: FormData) => api.invite(person.email ?? "", form.get("role") as Role),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["people"] }),
  });
  if (person.access === "invited" && !invite.data) return null;
  return (
    <form
      className="card flex flex-col items-start gap-3 p-5 *:w-full"
      onSubmit={(e) => {
        e.preventDefault();
        invite.mutate(new FormData(e.currentTarget));
      }}
    >
      <h2>Invite {person.name}</h2>
      {invite.data ? (
        <Invited {...invite.data} />
      ) : person.email ? (
        <>
          <p>When they join, they can change the apps and systems they own.</p>
          <SelectField label="Role" name="role" defaultValue="member">
            {roleOptions}
          </SelectField>
          {invite.error && <Alert>{invite.error.message}</Alert>}
          <button type="submit" className="btn" disabled={invite.isPending}>
            Send invitation
          </button>
        </>
      ) : (
        <p>
          <Link to="/people/$id/edit" params={{ id: person.id }} className="underline">
            Add their email address
          </Link>{" "}
          first.
        </p>
      )}
    </form>
  );
}

/** Saves, reads everything again, and opens the record. */
export function useSave<T extends { id: string }>(
  save: (form: FormData) => Promise<T>,
  open: (id: string) => LinkProps,
) {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: save,
    onSuccess: async ({ id }) => {
      await queryClient.invalidateQueries();
      await navigate(open(id) as never);
    },
  });
}
export const textIn = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

export function RecordForm({
  save,
  back,
  action,
  children,
}: {
  save: { mutate: (form: FormData) => void; isPending: boolean; error: Error | null };
  back: LinkProps;
  action: string;
  children: ReactNode;
}) {
  return (
    <form
      className="card marks-required flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <RequiredNote />
      {children}
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>
          {action}
        </button>
        <Link {...back} className="btn">
          Cancel
        </Link>
      </div>
    </form>
  );
}

function PersonForm({ person }: { person?: PersonDetail }) {
  const { data: teams } = useSuspenseQuery(queries.teams);
  const joined = person?.access === "member";
  const save = useSave(
    (form) => {
      const input = {
        name: textIn(form, "name"),
        title: textIn(form, "title") || null,
        teamId: textIn(form, "teamId") || null,
        ...(joined ? {} : { email: textIn(form, "email") || null }),
      };
      return person ? api.updatePerson(person.id, input) : api.createPerson(input);
    },
    (id) => ({ to: "/people/$id", params: { id } }),
  );
  return (
    <RecordForm
      save={save}
      back={person ? { to: "/people/$id", params: { id: person.id } } : { to: "/people" }}
      action={person ? "Save" : "Add person"}
    >
      <TextField label="Name" name="name" defaultValue={person?.name} maxLength={120} autoComplete="off" required />
      <TextField
        label="Email"
        name="email"
        type="email"
        defaultValue={person?.email ?? ""}
        autoComplete="off"
        disabled={joined}
        hint={
          joined
            ? "They sign in with this address, so it can't be changed here."
            : "If they join with this address, they get the apps and systems that are in their name."
        }
      />
      <TextField label="Job title" name="title" defaultValue={person?.title ?? ""} maxLength={120} autoComplete="off" />
      <SelectField label="Team" name="teamId" defaultValue={person?.team?.id ?? ""}>
        <option value="">No team</option>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
    </RecordForm>
  );
}

const LOGGED = "Every change goes in the activity log.";

export function NewPerson() {
  return (
    <>
      <PageHeader
        back={<Back to="/people">People</Back>}
        title="Add a person"
        sub="This lists them. It doesn't invite them to sign in."
      />
      <PersonForm />
    </>
  );
}

export function EditPerson() {
  const { id } = useParams({ from: "/shell/people/$id/edit" });
  const { data: person } = useSuspenseQuery(queries.person(id));
  return (
    <>
      <PageHeader back={<Back to="/people">People</Back>} title={`Edit ${person.name}`} sub={LOGGED} />
      <PersonForm person={person} />
    </>
  );
}

export function Teams() {
  const { org } = useMe();
  const { data: teams } = useSuspenseQuery(queries.teams);
  return (
    <>
      <PageHeader title="Teams" sub="Who's in each team, and the apps it looks after.">
        {isAdmin(org) && (
          <Link to="/teams/new" className="btn btn-primary">
            <Icon name="plus" />
            Add team
          </Link>
        )}
      </PageHeader>
      <Listing
        items={teams}
        what="teams"
        text={(t) => `${t.name} ${t.description}`}
        row={(t) => (
          <Row
            key={t.id}
            to="/teams/$id"
            params={{ id: t.id }}
            name={t.name}
            about={`${plural(t.people, "person", "people")}, ${plural(t.apps, "app")} in use`}
          />
        )}
        empty="No teams yet."
      />
    </>
  );
}

export function TeamPage() {
  const { id } = useParams({ from: "/shell/teams/$id" });
  const { org } = useMe();
  const { data: team } = useSuspenseQuery(queries.team(id));
  return (
    <>
      <PageHeader
        back={<Back to="/teams">Teams</Back>}
        title={team.name}
        sub={<span className="[overflow-wrap:anywhere]">{team.description || "No description yet."}</span>}
      >
        {isAdmin(org) && (
          <Link to="/teams/$id/edit" params={{ id }} className="btn">
            Edit
          </Link>
        )}
      </PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Linked title="People" empty="Nobody is in this team yet. An admin can add people from their own pages.">
          {team.people.map((p) => personRow(p, false))}
        </Linked>
        <Linked title="Apps" empty="This team has no apps in use.">
          {team.apps.map(appRow)}
        </Linked>
        {team.useCases && (
          <Linked title="Use cases" empty="No use case names this team.">
            {team.useCases.map(useCaseRow)}
          </Linked>
        )}
        <TeamDesignSystem teamId={id} />
      </div>
      {isAdmin(org) && (
        <DeleteRecord
          name={team.name}
          about="Its people, apps and use cases stay, without a team. This can't be undone."
          remove={() => api.deleteTeam(id)}
          to="/teams"
        />
      )}
    </>
  );
}

function TeamForm({ team }: { team?: TeamDetail }) {
  const save = useSave(
    (form) => {
      const input = { name: textIn(form, "name"), description: textIn(form, "description") };
      return team ? api.updateTeam(team.id, input) : api.createTeam(input);
    },
    (id) => ({ to: "/teams/$id", params: { id } }),
  );
  return (
    <RecordForm
      save={save}
      back={team ? { to: "/teams/$id", params: { id: team.id } } : { to: "/teams" }}
      action={team ? "Save" : "Add team"}
    >
      <TextField label="Name" name="name" defaultValue={team?.name} maxLength={120} autoComplete="off" required />
      <TextArea
        label="Description"
        name="description"
        defaultValue={team?.description}
        maxLength={2000}
        rows={3}
        hint="What this team looks after"
      />
    </RecordForm>
  );
}

export function NewTeam() {
  return (
    <>
      <PageHeader
        back={<Back to="/teams">Teams</Back>}
        title="Add a team"
        sub="You can choose who's in it on each person's page."
      />
      <TeamForm />
    </>
  );
}

export function EditTeam() {
  const { id } = useParams({ from: "/shell/teams/$id/edit" });
  const { data: team } = useSuspenseQuery(queries.team(id));
  return (
    <>
      <PageHeader back={<Back to="/teams">Teams</Back>} title={`Edit ${team.name}`} sub={LOGGED} />
      <TeamForm team={team} />
    </>
  );
}

/** Headings and links, for the More page. */
export function LinkGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="flex flex-col gap-2" aria-labelledby={id}>
      <h2 id={id} className="px-1">
        {title}
      </h2>
      <Rows label={title}>{children}</Rows>
    </section>
  );
}
