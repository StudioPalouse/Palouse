import type { Connection, Inspection, InspectRepoInput } from "@palouse/schemas";
import { Alert, Icon, Loading, TextField } from "@palouse/ui";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ApiError, api, queries, queryClient } from "../api.ts";
import { Back, PageHeader, useMe } from "../layout.tsx";
import { AppForm, ForRequest, useRequest } from "./app-form.tsx";

/** How connecting GitHub ended. The server only ever sends one of these words. */
const PROBLEMS: Record<string, string> = {
  expired: "That took too long, or was started by someone else. Connect GitHub again.",
  "not-allowed": "Only a Palouse admin can connect GitHub.",
  requested: "Your GitHub organization has to approve Palouse first. Come back and connect once it's approved.",
  canceled: "GitHub wasn't connected. Nothing changed.",
  failed: "GitHub didn't answer. Try connecting again.",
  "not-admin": "You need to be an owner of that GitHub organization to connect it. Ask an owner to do it.",
  "not-installed": "Palouse isn't installed on a GitHub account you own. Choose Connect GitHub to install it.",
  several: "Palouse is installed on more than one account you own. Choose Connect GitHub and pick the one you want.",
};

export function NewApp() {
  const { github } = useSearch({ strict: false }) as { github?: string };
  const { request, loading, error } = useRequest();
  const [found, setFound] = useState<Inspection>();
  return (
    <>
      <PageHeader
        back={<Back to="/apps">Apps</Back>}
        title="Add an app"
        sub="Point Palouse at its repo and it fills in the details."
      >
        <Link to="/apps/new/by-hand" search={(request ? { request: request.id } : {}) as never} className="btn">
          No repo? Add it by hand
        </Link>
      </PageHeader>
      <ForRequest request={request} error={error} />
      {found ? (
        <Found inspection={found} onBack={() => setFound(undefined)}>
          {loading ? <Loading /> : <AppForm key={found.id} inspection={found} request={request} />}
        </Found>
      ) : (
        <>
          {github === "connected" && (
            <p role="status" className="flex items-center gap-2 px-1 text-(--ok)">
              <Icon name="ok" />
              GitHub is connected. Choose a repo to add.
            </p>
          )}
          {github && PROBLEMS[github] && <Alert>{PROBLEMS[github]}</Alert>}
          <ChooseRepo onFound={setFound} />
        </>
      )}
    </>
  );
}

/** For an app that was added by hand and turns out to have a repo. */
export function LinkRepo() {
  const { id } = useParams({ from: "/shell/apps/$id/repo" });
  const { data: app } = useSuspenseQuery(queries.app(id));
  const [found, setFound] = useState<Inspection>();
  return (
    <>
      <PageHeader
        back={<Back to="/apps">Apps</Back>}
        title={`Link a repo to ${app.name}`}
        sub="Palouse fills in what's missing and keeps the rest."
      />
      {found ? (
        <Found inspection={found} onBack={() => setFound(undefined)}>
          <AppForm key={found.id} app={app} inspection={found} />
        </Found>
      ) : (
        <ChooseRepo onFound={setFound} />
      )}
    </>
  );
}

function Found({
  inspection: { repo, existing },
  onBack,
  children,
}: {
  inspection: Inspection;
  onBack: () => void;
  children: React.ReactNode;
}) {
  const place = [repo.fullName, repo.folder].filter(Boolean).join("/");
  return (
    <>
      <section className="card flex max-w-[760px] flex-wrap items-center gap-3 p-5">
        <div className="min-w-0 flex-[1_1_240px]">
          <h2 className="[overflow-wrap:anywhere]">{place}</h2>
          <p role="status">
            {existing ? (
              <>
                This is already registered as{" "}
                <Link to="/apps/$id" params={{ id: existing.id }}>
                  {existing.name}
                </Link>
                .
              </>
            ) : (
              `Read from ${repo.branch} at ${repo.commit.slice(0, 7)}. Check these details before you save.`
            )}
          </p>
        </div>
        <button type="button" className="btn" onClick={onBack}>
          Use another repo
        </button>
      </section>
      {!existing && children}
    </>
  );
}

function ChooseRepo({ onFound }: { onFound: (inspection: Inspection) => void }) {
  const { org } = useMe();
  const { data } = useSuspenseQuery(queries.connections);
  const read = useMutation({
    mutationFn: (input: InspectRepoInput) => api.inspectRepo(input),
    onSuccess: (inspection) => {
      onFound(inspection);
      window.scrollTo({ top: 0 });
    },
  });
  const error = read.error;
  const fieldError = error instanceof ApiError && error.field === "repo" ? error.message : undefined;
  return (
    <>
      <form
        className="card marks-required flex max-w-[760px] flex-col gap-5 p-5"
        onSubmit={(e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          read.mutate({ repo: String(form.get("repo")), folder: String(form.get("folder")) });
        }}
      >
        <div className="grid gap-5 sm:grid-cols-[2fr_1fr]">
          <TextField
            label="Link to the repo"
            name="repo"
            required
            maxLength={500}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/company/app"
            error={fieldError}
          />
          <TextField
            label="Folder"
            name="folder"
            maxLength={300}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            hint="Only if the repo holds several apps"
          />
        </div>
        {error && !fieldError && <Alert>{error.message}</Alert>}
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn btn-primary" disabled={read.isPending}>
            {read.isPending ? "Reading the repo..." : "Read repo"}
          </button>
          <p className="small muted flex-[1_1_240px]">
            Palouse reads a few files, like the README and package list. It never runs the code.
          </p>
        </div>
      </form>
      {org.role !== "member" &&
        data.connections.map((c) => (
          <Repositories key={c.id} connection={c} busy={read.isPending} onChoose={(repo) => read.mutate({ repo })} />
        ))}
      {data.available && org.role === "admin" && <ConnectGitHub another={data.connections.length > 0} />}
    </>
  );
}

function ConnectGitHub({ another }: { another: boolean }) {
  const connect = useMutation({
    mutationFn: (installed: boolean) => api.connectGitHub(installed),
    onSuccess: ({ url }) => location.assign(url),
  });
  return (
    <section className="card flex max-w-[760px] flex-col gap-3 p-5">
      <h2>{another ? "Another GitHub account" : "Private repos"}</h2>
      <p>
        Connect GitHub to add private repos. You choose which ones on GitHub. Palouse can read them and show its results
        on commits, and can't change the code. You need to be an owner of the GitHub organization.
      </p>
      {connect.error && <Alert>{connect.error.message}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn" disabled={connect.isPending} onClick={() => connect.mutate(false)}>
          Connect GitHub
        </button>
        <button type="button" className="btn" disabled={connect.isPending} onClick={() => connect.mutate(true)}>
          It's already installed
        </button>
      </div>
    </section>
  );
}

const SHOWN = 20;
function Repositories({
  connection,
  busy,
  onChoose,
}: {
  connection: Connection;
  busy: boolean;
  onChoose: (repo: string) => void;
}) {
  const { org } = useMe();
  const lost = connection.removedAt !== null;
  const { data, error } = useQuery({ ...queries.repositories(connection.id), enabled: !lost });
  const [search, setSearch] = useState("");
  const [confirming, setConfirming] = useState(false);
  const disconnect = useMutation({
    mutationFn: () => api.disconnect(connection.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["connections"] }),
  });
  const wanted = search.trim().toLowerCase();
  const matching = (data?.repositories ?? []).filter((r) =>
    `${r.fullName} ${r.description ?? ""}`.toLowerCase().includes(wanted),
  );
  const problem = error ?? disconnect.error;
  return (
    <section className="card flex max-w-[760px] flex-col gap-3 p-5" aria-label={`Repos in ${connection.account}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="flex-1 [overflow-wrap:anywhere]">{connection.account}</h2>
        <a href={connection.settingsUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-6 items-center">
          Choose repos on GitHub
        </a>
      </div>
      {problem && <Alert>{problem.message}</Alert>}
      {lost && (
        <Alert>
          GitHub doesn't let Palouse in anymore, because it was uninstalled or paused there. Turn it back on at GitHub,
          or choose Connect GitHub below.
        </Alert>
      )}
      {!lost && connection.missingPermissions.length > 0 && (
        <Alert>
          An owner of this GitHub account has to approve new permissions, so that Palouse can{" "}
          {connection.missingPermissions
            .map((p) => (p === "checks" ? "show results on commits" : "scan pull requests"))
            .join(" and ")}
          . Everything else works.{" "}
          <a href={connection.settingsUrl} target="_blank" rel="noreferrer">
            Review them on GitHub
          </a>
        </Alert>
      )}
      {!lost && !data && !error && <p className="muted">Loading repos...</p>}
      {data && data.repositories.length > 5 && (
        <input
          type="search"
          className="input"
          aria-label={`Search repos in ${connection.account}`}
          placeholder="Search repos"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {data && matching.length === 0 && (
        <p>{wanted ? "No repos match that search." : "Palouse can't see any repos in this account yet."}</p>
      )}
      <ul>
        {matching.slice(0, SHOWN).map((r) => (
          <li key={r.id} className="flex items-center gap-3 border-t border-(--line) py-2.5">
            <div className="min-w-0 flex-1">
              <div className="font-medium [overflow-wrap:anywhere]">{r.fullName.split("/")[1]}</div>
              <div className="small muted [overflow-wrap:anywhere]">
                {[r.private ? "Private" : "Public", r.archived && "archived", r.description].filter(Boolean).join(", ")}
              </div>
            </div>
            <button
              type="button"
              className="btn"
              aria-label={`Add ${r.fullName}`}
              disabled={busy}
              onClick={() => onChoose(r.fullName)}
            >
              Add
            </button>
          </li>
        ))}
      </ul>
      {(matching.length > SHOWN || data?.more) && (
        <p className="small muted">
          Showing the first {Math.min(SHOWN, matching.length)}. Search for others, or paste a link above.
        </p>
      )}
      {org.role === "admin" && (
        <div className="flex flex-wrap items-center gap-2">
          {confirming ? (
            <>
              <span>Apps already added stay in Palouse.</span>
              <button type="button" className="btn" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
                Disconnect {connection.account}
              </button>
              <button type="button" className="btn" onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button type="button" className="btn" onClick={() => setConfirming(true)}>
              Disconnect
            </button>
          )}
        </div>
      )}
    </section>
  );
}
