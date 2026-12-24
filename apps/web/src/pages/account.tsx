import { PASSWORD_MIN } from "@palouse/schemas";
import { Alert, SelectField, TextField } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { api, currentOrg, queryClient } from "../api.ts";
import { ROLE_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";
import { TwoStep } from "./two-step.tsx";

export function Account() {
  const { user, org, organizations } = useMe();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="Account" sub={user.email}>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            await api.signOut();
            currentOrg.clear();
            queryClient.clear();
            await navigate({ to: "/sign-in" });
          }}
        >
          Sign out
        </button>
      </PageHeader>
      <section className="card flex max-w-[560px] flex-col gap-4 p-5">
        <dl className="facts">
          <dt>Name</dt>
          <dd>{user.name}</dd>
          <dt>Organization</dt>
          <dd>{org.name}</dd>
          <dt>Role</dt>
          <dd>{ROLE_LABEL[org.role]}</dd>
        </dl>
        {organizations.length > 1 && (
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
        )}
      </section>
      <TwoStep />
      <ChangePassword />
    </>
  );
}

function ChangePassword() {
  const change = useMutation({
    mutationFn: (form: FormData) => api.changePassword(String(form.get("current")), String(form.get("password"))),
  });
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5">
      <h2>Change your password</h2>
      <form
        className="flex flex-col items-start gap-4 *:w-full"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          change.mutate(new FormData(form), { onSuccess: () => form.reset() });
        }}
      >
        <TextField label="Current password" name="current" type="password" autoComplete="current-password" required />
        <TextField
          label="New password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={PASSWORD_MIN}
          hint={`At least ${PASSWORD_MIN} characters. This signs you out everywhere else.`}
          required
        />
        {change.error && <Alert>{change.error.message}</Alert>}
        {change.isSuccess && <p role="status">Your password is changed, and you're signed out everywhere else.</p>}
        <button type="submit" className="btn btn-primary" disabled={change.isPending}>
          Change password
        </button>
      </form>
    </section>
  );
}
