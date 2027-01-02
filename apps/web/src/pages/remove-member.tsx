import type { Member } from "@palouse/schemas";
import { Alert, SelectField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { plural } from "../format.ts";

/** Removing someone, with the chance to hand over the apps they own. Skipping it is fine. */
export function RemoveMember({ member, onClose }: { member: Member; onClose: () => void }) {
  const apps = useQuery(queries.memberApps(member.id));
  const people = useQuery(queries.people);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const remove = useMutation({
    mutationFn: () =>
      api.removeMember(member.id, {
        owners: Object.entries(owners).flatMap(([appId, ownerId]) => (ownerId ? [{ appId, ownerId }] : [])),
      }),
    // All but their apps: nobody has them anymore, so asking again would fail.
    onSuccess: () => queryClient.invalidateQueries({ predicate: (q) => q.queryKey[1] !== member.id }),
  });
  const error = remove.error ?? apps.error ?? people.error;
  const list = apps.data ?? [];
  const left = list.filter((a) => !owners[a.id]).length;
  const choices = (people.data ?? [])
    .filter((p) => p.access !== "left" && p.email !== member.email)
    .map((p) => (
      <option key={p.id} value={p.id}>
        {p.name}
      </option>
    ));
  return (
    <section className="flex flex-[1_1_100%] flex-col gap-4" aria-label={`Remove ${member.name}`}>
      <p>
        Remove {member.name}? They lose access right away.
        {list.length > 0 && ` They own ${plural(list.length, "app")}. You can choose who takes over now, or later.`}
      </p>
      {list.length > 1 && (
        <SelectField
          label="Give all of them to"
          value=""
          onChange={(e) => setOwners(Object.fromEntries(list.map((a) => [a.id, e.target.value])))}
        >
          <option value="">Choose a person</option>
          {choices}
        </SelectField>
      )}
      {list.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          {list.map((a) => (
            <SelectField
              key={a.id}
              label={`New owner of ${a.name}`}
              value={owners[a.id] ?? ""}
              onChange={(e) => setOwners({ ...owners, [a.id]: e.target.value })}
            >
              <option value="">Choose later</option>
              {choices}
            </SelectField>
          ))}
        </div>
      )}
      {list.length > 0 && left > 0 && (
        <p className="small muted">
          {left === 1 ? "One app" : `${left} apps`} will show that {left === 1 ? "it needs" : "they need"} an owner.
        </p>
      )}
      {error && <Alert>{error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn danger"
          disabled={remove.isPending || apps.isPending || people.isPending}
          onClick={() => remove.mutate()}
        >
          Remove
        </button>
        <button type="button" className="btn" disabled={remove.isPending} onClick={onClose}>
          Keep
        </button>
      </div>
    </section>
  );
}
