import { type Member, ROLES, type Role } from "@palouse/schemas";
import { Alert, SelectField, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { formatDay, plural, ROLE_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

const roleOptions = ROLES.map((r) => (
  <option key={r} value={r}>
    {ROLE_LABEL[r]}
  </option>
));

export function Members() {
  const { org } = useMe();
  const { data: members } = useSuspenseQuery(queries.members);
  const isAdmin = org.role === "admin";
  const change = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSettled: () => queryClient.invalidateQueries(),
  });
  return (
    <>
      <PageHeader title="Members" sub={`${plural(members.length, "person", "people")} can sign in to ${org.name}.`} />
      {isAdmin && <Invite />}
      {change.error && <Alert>{change.error.message}</Alert>}
      <ul className="card" aria-label="Members">
        {members.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 border-b border-(--line) px-4 py-3 last:border-0">
            <div className="min-w-0 flex-[1_1_200px]">
              <div className="font-semibold">
                {m.name}
                {m.isYou && <span className="muted font-normal"> (you)</span>}
              </div>
              <div className="small muted [overflow-wrap:anywhere]">{m.email}</div>
            </div>
            {isAdmin && !m.isYou ? (
              <MemberActions member={m} busy={change.isPending} run={change.mutate} />
            ) : (
              <span>{ROLE_LABEL[m.role]}</span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function MemberActions({
  member,
  busy,
  run,
}: {
  member: Member;
  busy: boolean;
  run: (fn: () => Promise<unknown>) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span>Remove {member.name}?</span>
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={() => run(() => api.removeMember(member.id))}
        >
          Remove
        </button>
        <button type="button" className="btn" onClick={() => setConfirming(false)}>
          Keep
        </button>
      </div>
    );
  }
  return (
    <div className="flex gap-2">
      <select
        className="input w-auto"
        aria-label={`Role for ${member.name}`}
        value={member.role}
        disabled={busy}
        onChange={(e) => {
          const role = e.target.value as Role;
          run(() => api.changeRole(member.id, role));
        }}
      >
        {roleOptions}
      </select>
      <button type="button" className="btn" aria-label={`Remove ${member.name}`} onClick={() => setConfirming(true)}>
        Remove
      </button>
    </div>
  );
}

function Invite() {
  const { data: invitations = [] } = useQuery(queries.invitations);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["invitations"] });
  const invite = useMutation({
    mutationFn: (form: FormData) => api.invite(String(form.get("email")), form.get("role") as Role),
    onSuccess: refresh,
  });
  const revoke = useMutation({ mutationFn: api.revokeInvitation, onSettled: refresh });
  return (
    <section className="card flex flex-col gap-4 p-5">
      <h2>Invite someone</h2>
      <form
        className="grid items-start gap-3 sm:grid-cols-[1fr_180px_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          invite.mutate(new FormData(form), { onSuccess: () => form.reset() });
        }}
      >
        <TextField label="Email" name="email" type="email" autoComplete="off" required />
        <SelectField label="Role" name="role" defaultValue="member" hint="Reviewers decide on releases">
          {roleOptions}
        </SelectField>
        <button type="submit" className="btn btn-primary sm:mt-[27px] sm:min-h-10" disabled={invite.isPending}>
          Send invitation
        </button>
      </form>
      {invite.error && <Alert>{invite.error.message}</Alert>}
      {invite.data?.sent && <p role="status">We emailed {invite.data.invitation.email}.</p>}
      {invite.data?.link && (
        <div role="status" className="flex flex-col gap-2">
          <p>The email didn't go out. Send {invite.data.invitation.email} this link yourself. It works once.</p>
          <input
            className="input font-(family-name:--font-mono)"
            aria-label="Invitation link"
            readOnly
            value={invite.data.link}
            onFocus={(e) => e.target.select()}
          />
        </div>
      )}
      {invitations.length > 0 && (
        <ul aria-label="Waiting to join">
          {invitations.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 border-t border-(--line) py-3 last:pb-0">
              <div className="min-w-0 flex-[1_1_200px]">
                <div className="[overflow-wrap:anywhere]">{i.email}</div>
                <div className="small muted">
                  {ROLE_LABEL[i.role]}. Expires {formatDay(i.expiresAt)}
                </div>
              </div>
              <button
                type="button"
                className="btn"
                aria-label={`Cancel the invitation for ${i.email}`}
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(i.id)}
              >
                Cancel
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
