import { type AgentAccess, type AnswerAgentInput, type ConnectedAgent, moduleOn } from "@palouse/schemas";
import { Alert, Loading, SelectField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ApiError, api, currentOrg, queries, queryClient } from "../api.ts";
import { formatDay } from "../format.ts";
import { Door, useMe } from "../layout.tsx";
import { ConfirmCode } from "./two-step.tsx";

/** What an agent asked for, exactly as it's in the address. It's signed, so it can't be read and written again. */
const ASKED = window.location.search;
const asked = new URLSearchParams(ASKED);
/** Where to go on after signing in, when an agent sent the person here. */
export const agentIsWaiting = asked.has("client_id") && asked.has("sig") ? `/oauth/consent${ASKED}` : null;

const CAN: Record<AgentAccess, string> = {
  read: "Can read",
  write: "Can read, and ask for AI tools",
};

/** The page where someone allows an agent, and picks the organization it's for. */
export function AllowAgent() {
  const me = useQuery({ ...queries.me, retry: false });
  const query = ASKED.slice(1);
  const agent = useQuery({
    queryKey: ["agent-asking"],
    queryFn: () => api.agentAsking(query),
    enabled: !!me.data && !!agentIsWaiting,
    retry: false,
  });
  if (!agentIsWaiting) return <AgentProblem />;
  if (me.error instanceof ApiError && me.error.status === 401) {
    location.replace(`/sign-in${ASKED}`);
    return null;
  }
  const error = me.error ?? agent.error;
  if (error) {
    return (
      <Door title="Connect an agent">
        <Alert>{error.message}</Alert>
        <Link to="/">Open Palouse</Link>
      </Door>
    );
  }
  if (!me.data || !agent.data) return <Loading />;
  const { name, website, returnsTo, asksToWrite } = agent.data;
  const { user, organizations } = me.data;
  const usable = organizations.filter((o) => moduleOn(o.modules, "systems"));
  return (
    <Door title={`Connect ${name}?`}>
      <ConfirmCode />
      <p>
        {website ? (
          <>
            This agent is from <b className="[overflow-wrap:anywhere]">{website}</b>.
          </>
        ) : (
          <>This agent chose its own name, and Palouse can't check who made it.</>
        )}{" "}
        {returnsTo ? (
          <>
            It gets its access at <b className="[overflow-wrap:anywhere]">{returnsTo}</b>.
          </>
        ) : (
          "It runs on this device."
        )}{" "}
        Only go on if you just started this yourself.
      </p>
      {!user.twoStep ? (
        <p>
          <Link to="/two-step" className="underline">
            Set up two-step sign-in
          </Link>{" "}
          first. Then start again from the agent.
        </p>
      ) : !usable.length ? (
        <p>
          Agents can look things up in the Systems module, and your organization doesn't use it. Ask an admin to turn it
          on.
        </p>
      ) : (
        <Choose
          query={query}
          organizations={usable}
          asksToWrite={asksToWrite}
          email={user.email}
          name={name}
          first={currentOrg.pick(usable)?.id ?? usable[0]?.id ?? ""}
        />
      )}
      {(!user.twoStep || !usable.length) && <Refuse query={query} />}
    </Door>
  );
}

/** Goes back to the agent, by way of an address that the server checked. */
function useAnswer() {
  return useMutation({
    mutationFn: async (answer: AnswerAgentInput) => {
      const { url } = await api.answerAgent(answer);
      if (/^(javascript|data|vbscript|blob):/i.test(url.trim())) throw new Error("This agent's address isn't safe.");
      location.assign(url);
    },
  });
}

function Refuse({ query }: { query: string }) {
  const answer = useAnswer();
  return (
    <>
      {answer.error && <Alert>{answer.error.message}</Alert>}
      <button
        type="button"
        className="btn"
        disabled={answer.isPending || answer.isSuccess}
        onClick={() => answer.mutate({ allow: false, query })}
      >
        Don't connect
      </button>
    </>
  );
}

function Choose(props: {
  query: string;
  organizations: { id: string; name: string }[];
  asksToWrite: boolean;
  email: string;
  name: string;
  first: string;
}) {
  const { query, organizations, asksToWrite } = props;
  const [organizationId, setOrganizationId] = useState(props.first);
  const [write, setWrite] = useState(false);
  const answer = useAnswer();
  const only = organizations.length === 1 ? organizations[0]?.name : null;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        answer.mutate({ allow: true, query, organizationId, access: write ? "write" : "read" });
      }}
    >
      {only ? (
        <p>
          It will use Palouse as you ({props.email}), in {only}.
        </p>
      ) : (
        <SelectField
          label="Organization"
          value={organizationId}
          onChange={(e) => setOrganizationId(e.target.value)}
          hint={`It will use Palouse as you (${props.email}), and only in this one`}
        >
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </SelectField>
      )}
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          It can look up what you can see: systems, people, vendors, incidents, use cases, AI tools, and the names of
          apps and findings.
        </li>
        <li>It can't approve anything, or change settings.</li>
        <li>What it reads goes to whoever runs it.</li>
      </ul>
      {asksToWrite && (
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0 accent-(--primary)"
            checked={write}
            onChange={(e) => setWrite(e.target.checked)}
          />
          <span>
            Let it ask for AI tools in my name
            <span className="small muted block">People still review every request</span>
          </span>
        </label>
      )}
      {answer.error && <Alert>{answer.error.message}</Alert>}
      <button type="submit" className="btn btn-primary" disabled={answer.isPending || answer.isSuccess}>
        Connect
      </button>
      <Refuse query={query} />
    </form>
  );
}

/** Says nothing from the address, because anyone can write a link to this page. */
export function AgentProblem() {
  return (
    <Door title="That didn't work">
      <p>The agent couldn't be connected. Go back to it and start again.</p>
      <Link to="/">Open Palouse</Link>
    </Door>
  );
}

/** On the account page: the person's own. */
export function YourAgents() {
  const { org, agentsCanSignIn } = useMe();
  const { data = [], error } = useQuery({ ...queries.agents, enabled: agentsCanSignIn });
  const mine = data.filter((a) => a.isYours);
  if (!agentsCanSignIn || !(mine.length || moduleOn(org.modules, "systems"))) return null;
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5" aria-labelledby="agents">
      <h2 id="agents">Connected agents</h2>
      <p>
        AI assistants and coding agents can look things up in Palouse as you. Add this address to yours as an MCP
        server, and it will ask you to sign in.
      </p>
      <Address />
      {error && <Alert>{error.message}</Alert>}
      {mine.length > 0 && <AgentList agents={mine} />}
    </section>
  );
}

/** On the organization page, for admins: everyone's. */
export function AllAgents() {
  const { agentsCanSignIn } = useMe();
  const { data = [], error } = useQuery({ ...queries.agents, enabled: agentsCanSignIn });
  if (!agentsCanSignIn) return null;
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5" aria-labelledby="all-agents">
      <h2 id="all-agents">Connected agents</h2>
      <p>
        AI assistants and coding agents that look things up in Palouse. Each one acts as the person who connected it.
        People connect their own from their{" "}
        <Link to="/account" className="underline">
          account page
        </Link>
        .
      </p>
      {error && <Alert>{error.message}</Alert>}
      {data.length ? <AgentList agents={data} owners /> : !error && <p className="muted">Nobody has one yet.</p>}
    </section>
  );
}

function Address() {
  const [copied, setCopied] = useState(false);
  const address = `${location.origin}/mcp`;
  return (
    <div className="flex flex-wrap gap-2">
      <input
        className="input min-w-0 flex-[1_1_220px] font-(family-name:--font-mono)"
        aria-label="Address for agents"
        readOnly
        value={address}
        onFocus={(e) => e.target.select()}
      />
      <button
        type="button"
        className="btn"
        onClick={() => navigator.clipboard.writeText(address).then(() => setCopied(true))}
      >
        {copied ? "Copied" : "Copy address"}
      </button>
    </div>
  );
}

const about = (a: ConnectedAgent): ReactNode =>
  `${a.website ? `From ${a.website}. ` : ""}${CAN[a.access]}. Connected ${formatDay(a.connectedAt)}. ${
    a.lastUsedAt ? `Last used ${formatDay(a.lastUsedAt)}.` : "Never used."
  }`;

function AgentList({ agents, owners }: { agents: ConnectedAgent[]; owners?: boolean }) {
  const [removing, setRemoving] = useState<string>();
  const remove = useMutation({
    mutationFn: api.disconnectAgent,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queries.agents.queryKey }),
  });
  return (
    <>
      {remove.error && <Alert>{remove.error.message}</Alert>}
      <ul aria-label={owners ? "Everyone's agents" : "Your agents"}>
        {agents.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 border-t border-(--line) py-3 last:pb-0">
            <div className="min-w-0 flex-[1_1_220px] [overflow-wrap:anywhere]">
              <div className="font-semibold">{a.name}</div>
              <div className="small muted">
                {owners && `${a.owner}. `}
                {about(a)}
              </div>
            </div>
            {removing === a.id ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>It stops working right away.</span>
                <button
                  type="button"
                  className="btn danger"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(a.id)}
                >
                  Disconnect
                </button>
                <button type="button" className="btn" onClick={() => setRemoving(undefined)}>
                  Keep
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn"
                aria-label={`Disconnect ${a.name}`}
                onClick={() => setRemoving(a.id)}
              >
                Disconnect
              </button>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
