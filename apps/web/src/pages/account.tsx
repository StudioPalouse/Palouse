import { SelectField } from "@palouse/ui";
import { useNavigate } from "@tanstack/react-router";
import { api, currentOrg, queryClient } from "../api.ts";
import { ROLE_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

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
    </>
  );
}
