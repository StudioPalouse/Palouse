import { needsTwoStep, PASSWORD_MIN } from "@palouse/schemas";
import { Alert, TextField } from "@palouse/ui";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { api, currentOrg, queryClient } from "../api.ts";
import { ROLE_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";
import { YourAgents } from "./agents.tsx";
import { Policies, SwitchOrganization } from "./organization.tsx";
import { YourTokens } from "./tokens.tsx";
import { TwoStep } from "./two-step.tsx";

export function Account() {
  const { user, org, organizations } = useMe();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title="User settings" sub={user.email}>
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
        <SwitchOrganization />
        <div className="flex flex-wrap gap-2">
          <Link to="/organization" className="btn">
            Organization settings
          </Link>
          <Link to="/approvals" className="btn lg:hidden">
            Approvals
          </Link>
          <Link to="/policies" className="btn lg:hidden">
            Policies
          </Link>
          <Link to="/release-rules" className="btn lg:hidden">
            Release rules
          </Link>
          <Link to="/design-systems" className="btn lg:hidden">
            Design systems
          </Link>
        </div>
      </section>
      <TwoStep user={user} required={organizations.some((o) => needsTwoStep(o))} />
      <ChangePassword />
      <YourAgents />
      <YourTokens />
      <Policies />
    </>
  );
}

export function ChangePassword() {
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
