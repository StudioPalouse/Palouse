import {
  type AgentFile,
  type AgentFileCopy,
  type AgentFormat,
  type App,
  PASTE_MAX,
  updateAgentFile,
} from "@palouse/schemas";
import { Alert, Icon } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { queries, saveText } from "../api.ts";
import { Back, PageHeader } from "../layout.tsx";

const ABOUT: Record<AgentFormat, { title: string; text: string }> = {
  agents: {
    title: "Most coding agents",
    text: "Codex, Cursor, GitHub Copilot and others read AGENTS.md. Put it at the top of the repo.",
  },
  claude: {
    title: "Claude Code",
    text: "Claude Code reads CLAUDE.md, and this one line sends it to AGENTS.md. Add both files. If the repo already has a CLAUDE.md, add the line to it.",
  },
  cursor: {
    title: "Cursor rules",
    text: "Only if you'd rather use Cursor's own rules than AGENTS.md. You don't need both.",
  },
  paste: {
    title: "Lovable, v0, Bolt and Replit",
    text: "These don't read a file, so paste this in the project's instructions or knowledge.",
  },
};
const STATE: Record<Exclude<AgentFileCopy["state"], "current">, string> = {
  outdated: "is out of date. Your policies, release rules or design system changed since it was made.",
  edited: "has changes in the part that Palouse made. A new copy takes them out.",
  broken:
    "has lines around Palouse's part that are changed, missing or there twice. Take that part out, then add a new one.",
};

const Copies = ({ copies }: { copies: AgentFileCopy[] }) => (
  <ul className="flex flex-col gap-2">
    {copies.map(({ path, state }) => (
      <li key={path} className="flex gap-2">
        <span className={`pt-0.5 ${state === "current" ? "text-(--ok)" : "text-(--medium)"}`}>
          <Icon name={state === "current" ? "ok" : "warn"} />
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="font-semibold">{path}</span> {state === "current" ? "is up to date." : STATE[state]}
        </span>
      </li>
    ))}
  </ul>
);

/** On the app's page. Leads to the files, and says so when one in the repo is old. */
export function AgentFilesCard({ app }: { app: App }) {
  const { data } = useQuery(queries.agentFiles(app.id, app.lastScan?.finishedAt ?? ""));
  const old = data?.copies?.filter((c) => c.state !== "current") ?? [];
  return (
    <section className="card flex flex-col items-start gap-2.5 p-5" aria-labelledby="agent-files">
      <h2 id="agent-files">For coding agents</h2>
      {old.length ? (
        <Copies copies={old} />
      ) : (
        <p>Your policies, release rules and design system, as files for agents that don't connect to Palouse.</p>
      )}
      <Link to="/apps/$id/agent-files" params={{ id: app.id }} className="btn">
        {old.length ? "Get the new files" : "Get the files"}
      </Link>
    </section>
  );
}

function File({ file }: { file: AgentFile }) {
  const { title, text } = ABOUT[file.format];
  const name = file.path?.split("/").at(-1);
  const copy = useMutation({
    mutationFn: () =>
      navigator.clipboard.writeText(file.text).catch(() => {
        throw new Error("Couldn't copy. Let this site use your clipboard, then try again.");
      }),
  });
  /** Happens in the browser, so the file they pick never leaves their computer. */
  const update = useMutation({
    mutationFn: async (theirs: globalThis.File) => {
      if (theirs.size > 1_000_000) throw new Error("That file is over 1 MB. Choose the instruction file itself.");
      const made = updateAgentFile(await theirs.text(), file.text);
      if ("problem" in made) throw new Error(made.problem);
      saveText(theirs.name, made.text);
      return theirs.name;
    },
  });
  const long = file.format === "paste" && file.text.length > PASTE_MAX;
  const error = copy.error ?? update.error;
  return (
    <section className="card flex max-w-[860px] flex-col gap-3 p-5" aria-label={title}>
      <h2>{title}</h2>
      <p className="max-w-[70ch]">{text}</p>
      {file.format === "paste" && (
        <p className={long ? "" : "small muted"}>
          {file.text.length.toLocaleString("en-US")} characters. Lovable takes up to {PASTE_MAX.toLocaleString("en-US")}
          {long
            ? ", so this won't fit there. Ask an admin to shorten the required policies."
            : ". v0 and Bolt don't say what their limit is."}
        </p>
      )}
      {file.leftOut.length > 0 && (
        <p className="[overflow-wrap:anywhere]">Didn't fit, and isn't in it: {file.leftOut.join(", ")}.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={() => copy.mutate()}>
          Copy {name ?? "text"}
        </button>
        {name && (
          <button type="button" className="btn" onClick={() => saveText(name, file.text)}>
            Download
          </button>
        )}
      </div>
      <p role="status" className="small muted empty:hidden">
        {copy.isSuccess && "Copied."}
      </p>
      {(file.format === "agents" || file.format === "cursor") && (
        <div className="flex flex-col items-start gap-2">
          <p className="max-w-[70ch]">
            Already have {name}? Choose it, and get it back with Palouse's part added or replaced. The rest stays as it
            is, and your file isn't sent anywhere.
          </p>
          <label className="btn relative overflow-hidden focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--link)">
            Update a file you have
            <input
              type="file"
              aria-label={`Your ${name}`}
              accept=".md,.mdc,.txt"
              className="absolute inset-0 cursor-pointer text-base opacity-0"
              onChange={(e) => {
                const [picked] = e.target.files ?? [];
                if (picked) update.mutate(picked);
                // So that choosing the same file again counts as a change.
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}
      {update.data && <p role="status">Saved {update.data} to your downloads. Put it back where it was.</p>}
      {error && <Alert>{error.message}</Alert>}
      <details>
        <summary className="min-h-11 cursor-pointer py-2">See what's in it</summary>
        <pre className="small whitespace-pre-wrap [overflow-wrap:anywhere]">{file.text}</pre>
      </details>
    </section>
  );
}

export function AgentFilesPage() {
  const { id } = useParams({ from: "/shell/apps/$id/agent-files" });
  const { data: app } = useSuspenseQuery(queries.app(id));
  const { data } = useSuspenseQuery(queries.agentFiles(id, app.lastScan?.finishedAt ?? ""));
  return (
    <>
      <PageHeader
        back={
          <Back to="/apps/$id" params={{ id }}>
            {app.name}
          </Back>
        }
        title="Files for coding agents"
        sub="How your company builds, for tools that don't connect to Palouse."
      />
      <p className="max-w-[70ch] px-1">
        They hold the policies and release rules for this app's risk tier, and your design system. An agent that
        connects to Palouse gets the same and is always up to date, so use that where you can.{" "}
        <Link to="/account" className="underline">
          Connect an agent
        </Link>
      </p>
      {!!data.copies?.length && (
        <section className="card flex max-w-[860px] flex-col gap-3 p-5" aria-labelledby="in-repo">
          <h2 id="in-repo">In the code, as of the last scan</h2>
          <Copies copies={data.copies} />
        </section>
      )}
      {data.files.map((file) => (
        <File key={file.format} file={file} />
      ))}
    </>
  );
}
