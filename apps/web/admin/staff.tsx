import type { StaffMember } from "@palouse/schemas";
import { Alert, Loading, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { queryClient, api as shared, queries as sharedQueries } from "../src/api.ts";
import { ChangePassword } from "../src/pages/account.tsx";
import { TwoStep } from "../src/pages/two-step.tsx";
import { api, queries } from "./api.ts";
import { PageHeader, Section } from "./layout.tsx";

export function Staff() {
  const { data, error } = useQuery(queries.staff);
  const add = useMutation({
    mutationFn: (form: FormData) => api.addStaff({ name: String(form.get("name")), email: String(form.get("email")) }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  return (
    <>
      <PageHeader title="Staff" sub="Who can open this portal. Everyone here can see and change every organization." />
      <section className="card flex flex-col gap-4 p-5" aria-label="Give someone access">
        <h2>Give someone access</h2>
        <form
          className="flex flex-wrap items-end gap-3 *:max-lg:basis-full lg:*:[.field]:flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            add.mutate(new FormData(form), { onSuccess: () => form.reset() });
          }}
        >
          <TextField label="Name" name="name" maxLength={120} autoComplete="off" required />
          <TextField label="Email" name="email" type="email" autoComplete="off" required />
          <button type="submit" className="btn btn-primary" disabled={add.isPending}>
            Give access
          </button>
        </form>
        {add.error && <Alert>{add.error.message}</Alert>}
        {add.data && (
          <p role="status">
            {add.data.sent
              ? "Done. We emailed them how to sign in."
              : "Done, but no email went out. Ask them to open this site and choose Forgot your password."}
          </p>
        )}
      </section>
      {error ? <Alert>{error.message}</Alert> : !data && <Loading />}
      {data && (
        <Section title="People with access">
          <ul>
            {data.map((p) => (
              <Person key={p.id} person={p} />
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function Person({ person }: { person: StaffMember }) {
  const [sure, setSure] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.removeStaff(person.id),
    onSettled: () => queryClient.invalidateQueries(),
  });
  return (
    <li className="flex flex-wrap items-center gap-3 border-t border-(--line) px-4 py-3">
      <div className="min-w-0 flex-[1_1_200px] [overflow-wrap:anywhere]">
        <div className="font-semibold">
          {person.name}
          {person.isYou && <span className="muted font-normal"> (you)</span>}
        </div>
        <div className="small muted">{person.email}</div>
        {!person.twoStep && <div className="small muted">Hasn't set up two-step sign-in, so can't get in yet</div>}
      </div>
      {!person.isYou &&
        (sure ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>Remove {person.name}?</span>
            <button type="button" className="btn danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </button>
            <button type="button" className="btn" onClick={() => setSure(false)}>
              Keep
            </button>
          </div>
        ) : (
          <button type="button" className="btn danger" onClick={() => setSure(true)}>
            Remove access
          </button>
        ))}
      {remove.error && <Alert>{remove.error.message}</Alert>}
    </li>
  );
}

export function Account() {
  const { data } = useSuspenseQuery(sharedQueries.me);
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="Account" sub={data.user.email}>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            await shared.signOut();
            queryClient.clear();
            await navigate({ to: "/sign-in" });
          }}
        >
          Sign out
        </button>
      </PageHeader>
      <TwoStep user={data.user} required />
      <ChangePassword />
    </>
  );
}
