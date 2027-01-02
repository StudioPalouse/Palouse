import { type ApiToken, type NewApiToken, TOKEN_MAX_DAYS, type TokenScope } from "@palouse/schemas";
import { Alert, SelectField, TextField } from "@palouse/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, queries, queryClient } from "../api.ts";
import { formatDay } from "../format.ts";
import { useMe } from "../layout.tsx";

const SCOPES: Record<TokenScope, [label: string, about: string]> = {
  read: [
    "Read",
    "Can see what you can in apps, findings, policies and the catalog, including vendor contacts, incidents and AI tools",
  ],
  write: [
    "Read and write",
    "Can also add and change apps, start scans, send in use cases and artifacts for review, ask for AI tools, and record how much one is used",
  ],
  "build-context": [
    "How to build here",
    "Can read your policies, design system and release rules, and no findings or lists of apps",
  ],
  "results:write": ["Send scan results", "Can send what your own scanner found in one app, and can't read anything"],
};
const LASTS = [30, 90, TOKEN_MAX_DAYS];
const refresh = () => queryClient.invalidateQueries({ queryKey: queries.tokens.queryKey });

/** On the account page: the person's own. */
export function YourTokens() {
  const { user, org } = useMe();
  const { data = [], error } = useQuery(queries.tokens);
  const [made, setMade] = useState<NewApiToken>();
  const mine = data.filter((t) => t.isYours);
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5" aria-labelledby="tokens">
      <h2 id="tokens">API tokens</h2>
      <p>
        A token lets a script use Palouse as you, in {org.name}. It can't approve anything, manage people or make more
        tokens.
      </p>
      {error && <Alert>{error.message}</Alert>}
      {made && <Made token={made} onDone={() => setMade(undefined)} />}
      {mine.length > 0 && <TokenList tokens={mine} />}
      {!user.twoStep ? (
        <p>
          <Link to="/two-step" className="underline">
            Set up two-step sign-in
          </Link>{" "}
          to make a token.
        </p>
      ) : (
        !made && <Make onMade={setMade} />
      )}
    </section>
  );
}

/** On the organization page, for admins: everyone's. */
export function AllTokens() {
  const { data = [], error } = useQuery(queries.tokens);
  return (
    <section className="card flex max-w-[560px] flex-col gap-4 p-5" aria-labelledby="all-tokens">
      <h2 id="all-tokens">API tokens</h2>
      <p>
        Scripts use these to reach Palouse. Each one acts as the person who made it. People make their own on their{" "}
        <Link to="/account" className="underline">
          account page
        </Link>
        .
      </p>
      {error && <Alert>{error.message}</Alert>}
      {data.length ? <TokenList tokens={data} owners /> : !error && <p className="muted">Nobody has one yet.</p>}
    </section>
  );
}

function Make({ onMade }: { onMade: (token: NewApiToken) => void }) {
  const [scope, setScope] = useState<TokenScope>("read");
  const sends = scope === "results:write";
  const apps = useQuery({ ...queries.apps, enabled: sends });
  const choices = apps.data?.filter((a) => a.canEdit && a.source && a.status !== "retired") ?? [];
  const make = useMutation({
    mutationFn: (form: FormData) =>
      api.createToken({
        name: String(form.get("name")),
        scope,
        ...(sends ? { appId: String(form.get("app")) } : {}),
        expiresInDays: Number(form.get("days")),
      }),
    onSuccess: async (token) => {
      onMade(token);
      await refresh();
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        make.mutate(new FormData(e.currentTarget));
      }}
    >
      <TextField
        label="What is it for?"
        name="name"
        maxLength={120}
        autoComplete="off"
        hint="Such as the script or computer that will use it"
        required
      />
      <SelectField
        label="What can it do?"
        value={scope}
        onChange={(e) => setScope(e.target.value as TokenScope)}
        hint={SCOPES[scope][1]}
      >
        {Object.entries(SCOPES).map(([key, [label]]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </SelectField>
      {sends &&
        (apps.data && !choices.length ? (
          <p>
            None of your apps are linked to a repo. Link one first, so Palouse knows which code the results are about.
          </p>
        ) : (
          <SelectField label="Which app?" name="app" required>
            {choices.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </SelectField>
        ))}
      {apps.error && <Alert>{apps.error.message}</Alert>}
      <SelectField label="Stops working after" name="days" defaultValue="90">
        {LASTS.map((days) => (
          <option key={days} value={days}>
            {days === TOKEN_MAX_DAYS ? "1 year" : `${days} days`}
          </option>
        ))}
      </SelectField>
      {make.error && <Alert>{make.error.message}</Alert>}
      <button type="submit" className="btn self-start" disabled={make.isPending || (sends && !choices.length)}>
        Make token
      </button>
    </form>
  );
}

function Made({ token, onDone }: { token: NewApiToken; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="flex flex-col gap-3">
      <p>Copy this token now and keep it somewhere safe, like a password manager. We won't show it again.</p>
      <input
        className="input font-(family-name:--font-mono)"
        aria-label={`Token for ${token.name}`}
        readOnly
        value={token.token}
        onFocus={(e) => e.target.select()}
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => navigator.clipboard.writeText(token.token).then(() => setCopied(true))}
        >
          {copied ? "Copied" : "Copy token"}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          I saved it
        </button>
      </div>
    </div>
  );
}

function TokenList({ tokens, owners }: { tokens: ApiToken[]; owners?: boolean }) {
  const [removing, setRemoving] = useState<string>();
  const remove = useMutation({ mutationFn: api.deleteToken, onSettled: refresh });
  return (
    <>
      {remove.error && <Alert>{remove.error.message}</Alert>}
      <ul aria-label={owners ? "Everyone's tokens" : "Your tokens"}>
        {tokens.map((t) => {
          const expired = new Date(t.expiresAt) < new Date();
          return (
            <li key={t.id} className="flex flex-wrap items-center gap-3 border-t border-(--line) py-3 last:pb-0">
              <div className="min-w-0 flex-[1_1_220px] [overflow-wrap:anywhere]">
                <div className="font-semibold">{t.name}</div>
                <div className="small muted">
                  {owners && `${t.owner}. `}
                  {SCOPES[t.scope][0]}
                  {t.app && ` for ${t.app.name}`}. Ends in {t.ending}.
                </div>
                <div className="small muted">
                  {t.lastUsedAt ? `Last used ${formatDay(t.lastUsedAt)}. ` : "Never used. "}
                  {expired ? "Expired" : "Expires"} {formatDay(t.expiresAt)}.
                </div>
              </div>
              {removing === t.id ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span>Whatever uses it stops working.</span>
                  <button
                    type="button"
                    className="btn danger"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(t.id)}
                  >
                    Remove
                  </button>
                  <button type="button" className="btn" onClick={() => setRemoving(undefined)}>
                    Keep
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Remove the token ${t.name}`}
                  onClick={() => setRemoving(t.id)}
                >
                  Remove
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
