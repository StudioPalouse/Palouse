import { KEEP_DELETED_MONTHS } from "@palouse/schemas";
import { Alert, Icon, SelectField, TextField } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, currentOrg, queries, queryClient } from "../api.ts";
import { ROLE_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

/** For people in more than one organization. */
export function SwitchOrganization() {
  const { org, organizations } = useMe();
  if (organizations.length < 2) return null;
  return (
    <SelectField
      label="Switch organization"
      value={org.id}
      onChange={(e) => {
        currentOrg.set(e.target.value);
        // Start clean, so nothing from the other organization stays on screen.
        location.assign("/");
      }}
    >
      {organizations.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </SelectField>
  );
}

/** Where to read how Palouse looks after people's data. */
export function Policies() {
  return (
    <section className="card max-w-[560px] overflow-hidden" aria-labelledby="policies">
      <h2 id="policies" className="px-4 pt-4 pb-2">
        Security and AI
      </h2>
      <ul>
        {(
          [
            ["/security", "Security and your data", "What we keep, where it is, and who can see it"],
            ["/ai-policy", "AI policy", "How Studio Palouse uses AI, in the product and to build it"],
          ] as const
        ).map(([to, title, about]) => (
          <li key={to} className="border-t border-(--line)">
            <Link to={to} className="finding-row">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">{title}</span>
                <span className="small muted">{about}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Organization() {
  const { org, organizations } = useMe();
  const isAdmin = org.role === "admin";
  return (
    <>
      <PageHeader title={org.name} sub={`Organization settings. You're ${isAdmin ? "an" : "a"} ${org.role} here.`}>
        <Link to="/members" className="btn">
          Members
        </Link>
      </PageHeader>
      {organizations.length > 1 && (
        <section className="card flex max-w-[560px] flex-col gap-4 p-5">
          <h2>Your organizations</h2>
          <SwitchOrganization />
        </section>
      )}
      {isAdmin ? (
        <Rename key={org.id} name={org.name} />
      ) : (
        <section className="card max-w-[560px] p-5">
          <dl className="facts">
            <dt>Name</dt>
            <dd>{org.name}</dd>
            <dt>Your role</dt>
            <dd>{ROLE_LABEL[org.role]}</dd>
          </dl>
          <p className="small muted pt-3">Only admins can change these.</p>
        </section>
      )}
      <Policies />
      {isAdmin && <Delete name={org.name} />}
    </>
  );
}

function Rename({ name }: { name: string }) {
  const save = useMutation({
    mutationFn: (form: FormData) => api.renameOrganization(String(form.get("name")).trim()),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queries.me.queryKey }),
  });
  return (
    <form
      className="card flex max-w-[560px] flex-col gap-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}
    >
      <TextField label="Organization name" name="name" defaultValue={name} maxLength={120} required />
      {save.error && <Alert>{save.error.message}</Alert>}
      {save.isSuccess && <p role="status">Saved.</p>}
      <button type="submit" className="btn self-start" disabled={save.isPending}>
        Save name
      </button>
    </form>
  );
}

function Delete({ name }: { name: string }) {
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api.deleteOrganization(typed.trim()),
    onSuccess: () => {
      currentOrg.clear();
      queryClient.clear();
      location.assign("/");
    },
  });
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5">
      <h2>Delete this organization</h2>
      <p>
        Everyone loses access to {name} right away, and Palouse disconnects from its GitHub accounts. Your repos aren't
        touched.
      </p>
      <p>
        We keep the data for {KEEP_DELETED_MONTHS} months in case this was a mistake, then erase it. Until then, we can
        bring it back if an admin asks.
      </p>
      {asking ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            remove.mutate();
          }}
        >
          <TextField
            label={`Type ${name} to confirm`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            required
          />
          {remove.error && <Alert>{remove.error.message}</Alert>}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className="btn danger"
              disabled={typed.trim() !== name.trim() || remove.isPending || remove.isSuccess}
            >
              Delete for everyone
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAsking(false);
                setTyped("");
              }}
            >
              Keep it
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn danger self-start" onClick={() => setAsking(true)}>
          <Icon name="warn" />
          Delete organization
        </button>
      )}
    </section>
  );
}
