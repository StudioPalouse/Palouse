import { type Invitation, type Member, ROLES, type Role } from "@palouse/schemas";
import { Alert, SelectField, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, modulesOn, queries, queryClient } from "../api.ts";
import { formatDay, plural, ROLE_LABEL } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

export const roleOptions = ROLES.map((r) => (
  <option key={r} value={r}>
    {ROLE_LABEL[r]}
  </option>
));

/** Everyone who's listed, or only those who can sign in. Without modules there's only the second. */
export const PeopleParts = () =>
  modulesOn() && (
    <nav className="choices self-start" aria-label="Show">
      <Link to="/people" activeOptions={{ exact: true }}>
        Everyone
      </Link>
      <Link to="/members">Members</Link>
    </nav>
  );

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
      <PageHeader title="People" sub={`${plural(members.length, "person", "people")} can sign in to ${org.name}.`} />
      <PeopleParts />
      {isAdmin && <Requests />}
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
              {isAdmin && !m.twoStep && <div className="small muted">Two-step sign-in is off</div>}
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
  const [confirming, setConfirming] = useState<"remove" | "two-step" | null>(null);
  if (confirming === "remove") {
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
        <button type="button" className="btn" onClick={() => setConfirming(null)}>
          Keep
        </button>
      </div>
    );
  }
  if (confirming === "two-step") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-[1_1_220px]">
          Did {member.name} lose their phone? Check with them in person or by phone first. This signs them out, and they
          set up two-step sign-in again.
        </span>
        <button
          type="button"
          className="btn danger"
          disabled={busy}
          onClick={() => {
            setConfirming(null);
            run(() => api.resetTwoStep(member.id));
          }}
        >
          Reset
        </button>
        <button type="button" className="btn" onClick={() => setConfirming(null)}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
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
      <button
        type="button"
        className="btn"
        aria-label={`Remove ${member.name}`}
        onClick={() => setConfirming("remove")}
      >
        Remove
      </button>
      {member.twoStep && (
        <button
          type="button"
          className="btn"
          aria-label={`Reset two-step sign-in for ${member.name}`}
          onClick={() => setConfirming("two-step")}
        >
          Reset two-step
        </button>
      )}
    </div>
  );
}

/** People with an address at the company who asked to join. Letting them in sends an ordinary invitation. */
function Requests() {
  const { data: invitations = [] } = useQuery(queries.invitations);
  const asked = invitations.filter((i) => i.requested);
  const answer = useMutation({
    mutationFn: async ({ id, email, accept }: { id: string; email: string; accept: boolean }) =>
      accept ? api.invite(email, "member") : void (await api.revokeInvitation(id)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["invitations"] }),
  });
  if (!asked.length && !answer.data && !answer.error) return null;
  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="requests">
      <h2 id="requests">Asking to join</h2>
      {answer.error && <Alert>{answer.error.message}</Alert>}
      {answer.data && (
        <p role="status" className="[overflow-wrap:anywhere]">
          {answer.data.sent
            ? `We emailed ${answer.data.invitation.email} a link. They join as a member when they open it.`
            : `The email didn't go out. Send ${answer.data.invitation.email} this link yourself: ${answer.data.link}`}
        </p>
      )}
      <ul>
        {asked.map(({ id, email }) => (
          <li key={id} className="flex flex-wrap items-center gap-3 border-t border-(--line) py-3 last:pb-0">
            <div className="min-w-0 flex-[1_1_200px] [overflow-wrap:anywhere]">{email}</div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary"
                aria-label={`Let ${email} in`}
                disabled={answer.isPending}
                onClick={() => answer.mutate({ id, email, accept: true })}
              >
                Let them in
              </button>
              <button
                type="button"
                className="btn"
                aria-label={`Turn down ${email}`}
                disabled={answer.isPending}
                onClick={() => answer.mutate({ id, email, accept: false })}
              >
                Turn down
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What happened to an invitation, with the link when the email didn't go out. */
export function Invited({ invitation, link }: { invitation: Invitation; link: string | null }) {
  if (!link) return <p role="status">We emailed {invitation.email}.</p>;
  return (
    <div role="status" className="flex flex-col gap-2">
      <p>The email didn't go out. Send {invitation.email} this link yourself. It works once.</p>
      <input
        className="input font-(family-name:--font-mono)"
        aria-label="Invitation link"
        readOnly
        value={link}
        onFocus={(e) => e.target.select()}
      />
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
        <button
          type="submit"
          className="btn btn-primary sm:mt-[27px] lg:pointer-fine:min-h-10"
          disabled={invite.isPending}
        >
          Send invitation
        </button>
      </form>
      {invite.error && <Alert>{invite.error.message}</Alert>}
      {invite.data && <Invited {...invite.data} />}
      {invitations.some((i) => !i.requested) && (
        <ul aria-label="Waiting to join">
          {invitations
            .filter((i) => !i.requested)
            .map((i) => (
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
