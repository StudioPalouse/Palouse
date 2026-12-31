import { requiredTooLong, type Standard, standardText } from "@palouse/schemas";
import { Alert, Icon, TextArea, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { formatDay, plural } from "../format.ts";
import { PageHeader, useMe } from "../layout.tsx";

const refresh = () => queryClient.invalidateQueries({ queryKey: queries.standards.queryKey });

/** Text for a coding agent's instructions, such as CLAUDE.md or AGENTS.md. */
const forAgents = (organization: string, standards: Standard[]) =>
  [
    `# How apps are built at ${organization}`,
    "",
    "Follow these policies in everything you build or change. If one doesn't fit, say so and ask before you go another way.",
    ...standards.flatMap((s) => ["", standardText(s)]),
    "",
  ].join("\n");

function useCopy() {
  const { org } = useMe();
  const { data = [] } = useQuery(queries.standards);
  return useMutation({ mutationFn: () => navigator.clipboard.writeText(forAgents(org.name, data)) });
}

/** For pages other than this one. Shows nothing when there are no policies. */
export function CopyPolicies() {
  const { data = [] } = useQuery(queries.standards);
  const copy = useCopy();
  if (!data.length) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => copy.mutate()}>
        Copy policies for a coding agent
      </button>
      {copy.isSuccess && <span role="status">Copied {plural(data.length, "policy", "policies")}.</span>}
      {copy.error && <Alert>Couldn't copy. Let this site use your clipboard, then try again.</Alert>}
    </>
  );
}

export function Standards() {
  const { org } = useMe();
  const { data: standards } = useSuspenseQuery(queries.standards);
  const [adding, setAdding] = useState(false);
  const isAdmin = org.role === "admin";
  const copy = useCopy();
  return (
    <>
      <PageHeader title="Policies" sub="How apps get built here, for people and their coding agents.">
        {standards.length > 0 && (
          <button type="button" className="btn" onClick={() => copy.mutate()}>
            Copy for a coding agent
          </button>
        )}
        {isAdmin && !adding && (
          <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            Add policy
          </button>
        )}
      </PageHeader>
      <div className="px-1">
        <p className="max-w-[70ch]">
          These say how to build. The release rules decide whether an app can be released, and don't check these yet.
        </p>
        <Link to="/release-rules" className="inline-flex min-h-6 items-center">
          See the release rules
        </Link>
      </div>
      {isAdmin && requiredTooLong(standards) && <Alert>{requiredTooLong(standards)}</Alert>}
      {copy.isSuccess && (
        <p role="status" className="px-1">
          Copied {plural(standards.length, "policy", "policies")}. Paste them into your project's CLAUDE.md, AGENTS.md
          or the instructions of the tool you build with.
        </p>
      )}
      {copy.error && <Alert>Couldn't copy. Let this site use your clipboard, then try again.</Alert>}
      {adding && (
        <section className="card p-5">
          <StandardForm
            title="Add a policy"
            action="Add policy"
            save={api.createStandard}
            onDone={() => setAdding(false)}
          />
        </section>
      )}
      {standards.length === 0 ? (
        !adding && (
          <p className="card p-5">
            {isAdmin
              ? "No policies yet. Add one for something you keep telling people or their coding agents."
              : "No policies yet. Ask an admin to add the ones your team should follow."}
          </p>
        )
      ) : (
        <ul className="card" aria-label="Policies">
          {standards.map((s) => (
            <li key={s.id} className="border-b border-(--line) p-5 last:border-0">
              <Entry standard={s} canEdit={isAdmin} />
            </li>
          ))}
        </ul>
      )}
      <p className="small muted px-1">
        Palouse doesn't check apps against these yet. They're here to be read and followed.
        {!isAdmin && " Only admins can change them."}
      </p>
    </>
  );
}

function Entry({ standard: s, canEdit }: { standard: Standard; canEdit: boolean }) {
  const [doing, setDoing] = useState<"edit" | "delete" | null>(null);
  const remove = useMutation({ mutationFn: () => api.deleteStandard(s.id), onSuccess: refresh });
  if (doing === "edit") {
    return (
      <StandardForm
        title={`Change ${s.title}`}
        action="Save"
        standard={s}
        // The rest of what it says stays as it is.
        save={(input) => {
          const { id, version, updatedAt, names, ...content } = s;
          return api.publishStandard(id, { ...content, ...input, basedOn: version });
        }}
        onDone={() => setDoing(null)}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-start gap-3">
      <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
        <h2 className="[overflow-wrap:anywhere]">{s.title}</h2>
        <p className="max-w-[75ch] whitespace-pre-wrap [overflow-wrap:anywhere]">{s.guidance}</p>
        <p className="small muted">
          Version {s.version}, published {formatDay(s.updatedAt)}
        </p>
        {remove.error && <Alert>{remove.error.message}</Alert>}
      </div>
      {canEdit &&
        (doing === "delete" ? (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn danger"
              aria-label={`Delete ${s.title} for everyone`}
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Delete for everyone
            </button>
            <button type="button" className="btn" onClick={() => setDoing(null)}>
              Keep it
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn" aria-label={`Edit ${s.title}`} onClick={() => setDoing("edit")}>
              Edit
            </button>
            <button type="button" className="btn" aria-label={`Delete ${s.title}`} onClick={() => setDoing("delete")}>
              Delete
            </button>
          </div>
        ))}
    </div>
  );
}

function StandardForm({
  title,
  action,
  standard,
  save,
  onDone,
}: {
  title: string;
  action: string;
  standard?: Standard;
  save: (input: { title: string; guidance: string }) => Promise<unknown>;
  onDone: () => void;
}) {
  const send = useMutation({
    mutationFn: (form: FormData) => save({ title: String(form.get("title")), guidance: String(form.get("guidance")) }),
    onSuccess: async () => {
      await refresh();
      onDone();
    },
  });
  return (
    <form
      className="flex max-w-[75ch] flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        send.mutate(new FormData(e.currentTarget));
      }}
    >
      <h2>{title}</h2>
      <TextField label="Policy" name="title" defaultValue={standard?.title} maxLength={120} required />
      <TextArea
        label="What builders should do"
        name="guidance"
        defaultValue={standard?.guidance}
        maxLength={4_000}
        rows={5}
        hint="Say what to do and how. Don't put passwords or keys here."
        required
      />
      {send.error && <Alert>{send.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={send.isPending}>
          {action}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
