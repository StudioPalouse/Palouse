# Palouse v1 specification

Palouse is an open-core control plane for the apps a company builds with AI app builders, coding agents and low-code tools. IT and security teams use it to inventory, scan and govern those apps. The people who build them, and their coding agents, use it to get the company's design system, building standards and rules before they start, so apps come out consistent and get approved faster.

Palouse does not generate or host apps.

Status: approved. The build order is in [docs/milestones.md](docs/milestones.md), and the visual language is in [docs/design-system.md](docs/design-system.md).

## 1. Users

| User | Needs |
|---|---|
| IT admin (primary) | Know what exists, who owns it, what data it touches and whether it is safe to run |
| Security reviewer (primary) | Triage findings, decide on releases, and prove what was decided and why |
| Builder | Know the rules before building, see what blocks a release and how to fix it |
| Coding agent | One place to ask how we build here: design system, standards and policy. Register an app, fetch scan results |

## 2. Palouse and Patch

| | Palouse | Patch |
|---|---|---|
| Audience | IT and security | The whole business |
| Scope | Internally developed apps, in depth | Everything the business runs, bought or built, in breadth |
| Owns | Source links, scans, findings, policy, release approval, design conformance | Systems, vendors, owners, use cases, AI tool requests |

An app has one governance record, in Palouse. Patch shows that app as an artifact with a link back. Every app appears there by itself, as a draft until it's approved in Palouse.

**The list of systems has one home, and the customer picks it.** Many IT teams already keep one, in Patch, ServiceNow or a similar tool, and shouldn't have to keep a second. Palouse reads systems from that source, or keeps a simple list of names if there isn't one. Vendor, contract, owner and support details are never copied into Palouse. What Palouse adds is the link between an app and a system: which apps use it, how sensitive the data is, and whether that was found in the code or entered by a person. It gives those links back, so a system's page in Patch can show the internal apps that depend on it.

The Patch connection is part of core, like the other connectors.

The two may merge later, so Palouse keeps that door open:

- The same stack and auth library as Patch, and the same organization, team and person concepts.
- `external_refs` on apps, systems, teams and people, so records can be matched across products.
- No shared database and no shared code package yet. Integration goes through public APIs and events.

## 3. Architecture

TypeScript end to end, with Postgres as the only stateful service. The one exception is the scanners, which are existing third-party binaries.

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node, pnpm workspaces | Same as Patch |
| HTTP | Hono with Zod-validated routes, OpenAPI generated from the schemas | One schema for API, CLI, MCP and docs |
| Database | Postgres, Drizzle, SQL migrations | Same as Patch |
| Jobs | Our own tables in Postgres | No Redis, and the queue follows the same row-level security as everything else. pg-boss makes and owns its tables, which doesn't fit that |
| Auth | Better Auth: email and password, API tokens, OAuth for MCP clients | Same as Patch. SSO/SCIM added in `/ee` |
| Web | React, Vite, TanStack Router and Query, Tailwind | Same as Patch |
| Scanners | Opengrep, Gitleaks, Trivy, OSV-Scanner | Orchestrated, never reimplemented |
| AI review | Claude, through Anthropic's API | Optional and off by default. Reasons about what the app does, which fixed rules can't |

### Layout

```
apps/
  server/     Hono API, MCP endpoint, webhooks, serves the web build, and runs the jobs: scans, URL checks, webhook delivery
  web/        React app
  cli/        `palouse` CLI
packages/
  core/       domain services; the only code that touches tenant data
  db/         schema, migrations, tenant-scoped client
  schemas/    Zod schemas and event types, shared everywhere
  ingest/     reads repositories and works out what an app is (reads files, never runs them)
  policy/     policy parsing and evaluation (pure functions)
  sarif/      SARIF parsing and normalization
  rules/      Palouse rule pack for AI-built apps
  review/     the AI review: prompts, and the checks on what the model answers
  design/     design token import, conformance check, agent file export
  ui/         components built on design/tokens.json
scanner/      scanner image and entry point
ee/           commercial features
design/       Palouse's own design tokens (W3C format)
fixtures/     deliberately vulnerable apps; never deployed
evals/        measures the AI review on small apps with known problems
```

Core never imports from `/ee`. The server loads `/ee` through a registration interface if it is present and licensed, and CI builds and tests core with `/ee` deleted.

### Processes

```
 GitHub / GitLab ─┐
 CLI / zip upload ┼─► server ──► Postgres ◄── worker ──► scanner (no network)
 Manual URL ──────┘     ▲          (jobs)       │
 Coding agents ─► /mcp ─┘                       ├──► URL checker (egress guarded)
                                                ├──► status checks
                                                └──► webhooks
```

## 4. Scanner isolation

Scanned code is untrusted and is never executed: no package installs, no build steps, no lockfile resolution.

1. The worker, part of the server, gets a scanner ready first, then streams the source from GitHub to it with a short-lived token. GitHub drops a download that waits for minutes. Archive extraction rejects symlinks, absolute paths and `..`, and caps file count, file size and total size.
2. The scanner reads the source read-only and writes raw results to a separate output directory.
3. The worker treats that output as hostile: size limits, schema validation, and escaping on display.
4. The source is deleted when the job ends, whether or not it succeeded. A sweeper removes leftovers.

If the organization has turned on the AI review, the scanner also returns the text of the app's own files, up to 600,000 characters. Secrets that Gitleaks found and the values in settings files are taken out inside the scanner. If Gitleaks failed, no text is returned. The worker sends it to Anthropic, never stores it, and forgets it when the scan ends.

| | Self-hosted | Hosted on Fly.io |
|---|---|---|
| Runs as | `scanner` container with `network_mode: none` | One short-lived Fly Machine per scan |
| Source | Read-only volume mount | Pushed over the private network |
| Root filesystem | Read-only, with tmpfs scratch space | Destroyed after the scan |
| Privileges | Non-root, all capabilities dropped, `no-new-privileges`, CPU, memory and PID limits | Own microVM, non-root |
| Between scans | The process exits after every job and the container restarts clean | New machine every time |
| Network | None | Network policy that denies egress, and no network interface for the scanner |

Self-hosted Palouse does not mount the Docker socket, because access to it is equivalent to root on the host. More scanner replicas give more parallel scans.

**Hosted isolation, proven on Fly.io.** A Fly network policy blocks the internet and our private network, but leaves Fly's internal DNS, its API and a local socket open. So the scanner also gives up its own network and privileges before it reads any source. Both layers are required, and a scan fails if either can't be set up. The tests and results are in [docs/scanner-isolation.md](docs/scanner-isolation.md).

**Vulnerability data.** Trivy and OSV-Scanner run offline against local databases. A separate `scanner-db` job, which has network access but never sees customer code, refreshes them daily. Every scan records the database version and age, and the UI warns when it is more than 7 days old.

**Rule licensing.** The Opengrep engine is LGPL-2.1, but both the `semgrep-rules` and `opengrep-rules` collections restrict commercial hosting. Palouse bundles neither. We ship our own rules, and self-hosters can point at any rule directory they are licensed to use.

## 5. Data model

Every tenant table has `organization_id`, and every foreign key between tenant tables includes it, so a row cannot reference another tenant's row. Postgres row-level security enforces the same boundary using a per-transaction setting. The app connects as a role that neither owns the tables nor can bypass row-level security.

| Entity | Key fields |
|---|---|
| `organization`, `member`, `invitation` | Managed by `packages/core`, so every change is checked and audited in the same transaction. Better Auth handles sign-in only, with two-step sign-in required for admins and reviewers, and for everyone when an admin says so. People can put it off once for 7 days. Deleting an organization closes it to everyone at once, and it is erased six months later. Its slug is the first part of its web address, as in `/ridgeline/findings`, and follows its name. Roles: admin, reviewer, member |
| `team` | name, external_refs |
| `person` | name, email, linked user (optional). Owners need not have a login |
| `app` | name, slug, owner, team, builder_tool, source_kind, deployed_url, deployed_at, risk_tier, status, last_scan_id, external_refs |
| `app_request` | name, purpose, who will use it, owner, systems and how sensitive their data is, ticket link, status (`waiting`, `asked`, `accepted`, `declined`), risk tier once accepted, app once added, version |
| `app_request_event` | request, person, what happened, note, whether they decided on their own request. Insert-only. The audit log leaves the note out, because it can't be erased from there |
| `environment` | kind (development, test, production), the company's own name, what a failed rule does, what happens when Palouse can't be reached. Belongs to the organization |
| `release` | app, commit, scan, rules result |
| `release_decision` | release, environment, answer, reasons, valid until, and any override: who, why, whether it was their own deployment |
| `deployment` | release, environment, decision (none if nobody asked), started by, link to the run, start, end, result, how we know |
| `system` | name, external_refs. One record however the name is typed, and duplicates can be combined |
| `app_system` | app, system, classification of the data (public, internal, confidential, regulated), evidence from the code. No evidence means a person added it |
| `source_connection` | provider (github, gitlab), installation id, account. GitHub tokens are made when needed and never stored |
| `repo_inspection` | What reading a repository found, kept for a day until someone confirms it. Only the person who asked can use it |
| `app_source` | app, provider's repository id, name, branch, folder, commit, what was detected. Several apps can share a repository, and one place can't be registered twice |
| `scan` | app, trigger, commit or upload digest, status, scanner versions, database versions, timings, error |
| `scan_run` | scan, tool, version, status, duration, error. The SARIF itself is read once and not kept: it is large, and could hold more of the customer's code than we need |
| `finding` | app, fingerprint, rule, tool, severity, category, location, redacted snippet, first seen, last seen, state |
| `finding_event` | finding, scan, whether it opened, resolved or came back. Changes made by people add an actor and reason |
| `waiver` | finding, reason, approved by, expires_at (required) |
| `policy`, `policy_version` | name, YAML, content hash, author, published_at. Versions are immutable |
| `policy_evaluation` | app, scan, policy version, outcome, results per check |
| `approval_request` | app, scan, commit, policy version, requested by, state |
| `approval_decision` | request, reviewer, decision, note |
| `design_system`, `design_system_version` | name, tokens JSON, npm package and version, component list |
| `conformance_result` | app, scan, design system version, counts, violations |
| `standard`, `standard_version` | topic, title, guidance, approved and avoided choices, applies-to, checks, owner. Published versions are immutable |
| `job` | type, organization (none for Palouse's own work), ids of what it's about, run-at, tries, lease, last error. Scans keep their own queue |
| `comment` | app, finding or approval, author, body, mentions, resolved_at |
| `notification`, `push_subscription` | person, event, channel, read_at. A notification keeps ids and a type, and its words are put together when shown |
| `ticket_link` | finding, app or approval, provider, external id, URL, external status, synced_at |
| `staff.action` | What staff changed from the admin portal, for whom and why. Insert-only. The `staff` schema also holds staff accounts, in copies of the sign-in tables |
| `audit_event` | actor, action, entity, before and after, previous hash, hash. People are kept as ids, never names or email addresses |
| `webhook_endpoint`, `event`, `webhook_delivery` | outbox and delivery log |
| `api_token` | member, name, scope, hash, expiry, last used. Acts as the person who made it, in one organization, with the role they have at that moment. It goes when they leave |

**App status** is derived, never edited by hand: `not_scanned`, `scanning`, `blocked`, `needs_review`, `approved`, `scan_failed`, `retired`. A failed scan never counts as a pass.

**Finding state:** `open`, `resolved`, `waived`, `false_positive`, `ruled_out`. Only the AI review sets `ruled_out`, and the finding opens again after a scan that doesn't rule it out. A finding resolves itself only when the tool that reported it runs successfully, could read the file, and no longer reports it. If the repo keeps files out of the download, the scan fails. It reopens if it returns.

**Fingerprints** come from the rule, the file path and the normalized code around the match, not the line number, so findings survive unrelated edits. The same secret found by two tools becomes one finding with two sources.

**Audit log.** The app role can only insert and read. Each event stores the hash of the one before it for that organization, so tampering is detectable. Events hold ids for people, and names are looked up when someone reads the log, so a person can be erased later without breaking the chain. The hash therefore proves which account did something, not what the account was called. Older events still hold names and are kept as they are. This does not stop a database superuser who rewrites the whole chain, and we say so in the docs.

## 6. Ingestion

Pointing at the repository is the main way to add an app. Palouse reads a few files and fills in the details, and a person confirms them.

1. **GitHub** (GitLab later in v1). Paste a link to a public repository, or connect the GitHub App for private ones. The app asks only to read contents, metadata and organization membership. Permission to write checks is asked for when status checks arrive. An admin or reviewer picks which private repositories become apps, and nothing is read or scanned until then.
2. **CLI or zip.** `palouse push` packs the working tree, respects `.gitignore` and prints what it will send. `.env` files are excluded, but their presence is reported.
3. **Manual registration.** For apps with no exportable source, such as Power Apps, Retool or ServiceNow. Takes a URL, a builder, an owner and the systems it uses. These apps get the external check and a policy questionnaire, and the UI always labels them "URL only", so nobody mistakes that for a source scan.

**What the repository fills in:**

| Detail | Evidence |
|---|---|
| Name, description | Repository or folder name, GitHub description, `package.json`, README |
| Builder tool | Files and packages the tool leaves behind, and who wrote recent commits. "Not known" when nothing shows it |
| Web address | The website set on GitHub, `CNAME`, `fly.toml`. The person still confirms it may be checked |
| Systems | npm and Python packages, setting names in `.env.example`, and folders such as `supabase/` |
| Owner | Suggested from recent commits, never set without asking |

Risk tier and data sensitivity are always a person's call. Each detected value shows where it was found.

This step reads text through GitHub's API, at one commit, with limits on file size and count. It doesn't clone, unpack or run anything, never opens a real `.env`, and keeps the names of settings but not their values. It covers package lists and example settings only, so the scanner will add systems found in the code itself.

**Who can connect GitHub.** The installation id that GitHub sends back can be forged, so Palouse also asks GitHub whether the person owns that account before connecting it. Members can add public repositories, but not reach private ones through Palouse.

## 7. Security analysis

Each scanner's output is normalized to SARIF 2.1.0 and then to `finding` rows. The raw SARIF isn't kept (see section 5).

Advice about reliability, such as a missing health check, is a note on the scan and not a finding.

### Rule pack for AI-built apps

| Rule | Detected from source | Detected from the URL |
|---|---|---|
| `palouse/unauthenticated-route` | Next.js, Express, Hono, FastAPI and Flask handlers with no recognized auth check | No |
| `palouse/supabase-rls-disabled` | Tables created in migrations without row-level security, or with an always-true policy | No |
| `palouse/firebase-open-rules` | Firestore, Realtime Database or Storage rules that allow public access | No |
| `palouse/service-key-in-client` | Service-role or admin keys reachable from client code | Keys in served JavaScript |
| `palouse/wildcard-cors` | Wildcard or reflected origins, worse with credentials | Response headers |
| `palouse/missing-security-headers` | Framework configuration | Response headers |

"No auth" is a judgment, so those findings carry a confidence level. Low-confidence findings never block a release.

Each finding also says whether it may affect the live app: yes, only building or testing, or not known. It comes from reading the code and the npm lockfile, never from running them. It only changes the order. It never changes the severity, hides a finding or counts as a pass, and not known is treated as yes. Supabase publishable and anon keys are public by design and are not reported as leaks.

### AI review

Runs after the scanners when an admin has turned it on. It asks Claude twice: once to profile the app, follow untrusted input, compare similar handlers and judge flawed packages, and once more to try to disprove each finding. The model gets no tools. Its answer is data that `packages/review` checks:

- A place it names has to exist in the code it was sent, or it's dropped.
- It can't change a scanner's severity. It adds a separate priority: now, soon or routine.
- It can't rule out a leaked secret, a flawed package or anything in a file it wasn't sent. To rule out any other scanner finding, it has to quote a line of code that's really there and isn't a comment.
- Whether our code imports a package is worked out by reading imports, not by the model.
- Findings are "likely" or "unverified". Palouse never runs scanned code, so nothing is "confirmed" by a test.
- An earlier AI finding closes only when the review shows the code that fixed it, or its file is gone.
- A review that fails or is refused makes the scan fail. The scanners' findings are still saved.

Each review records what it read, what it left out, what it ruled out and why, and what it didn't check. `evals/review` compares scans with and without it.

### External check

- Ordinary GET and HEAD requests to the registered origin only, rate limited, with an identifying user agent.
- It never submits forms, guesses paths, uses credentials it finds or queries a discovered Supabase or Firebase project.
- Requests to private, loopback, link-local and cloud metadata addresses are refused. The resolved address is pinned for the request and rechecked on every redirect.
- The person registering a URL confirms they are authorized to have it checked.

## 8. Policy

The app calls these **Release rules**, because the page called Policies holds the building standards in section 10. The API and code say policy.

Policies are YAML, validated against a published JSON Schema and versioned. Admins edit them in the UI.

```yaml
version: 1
name: Company baseline
tiers:
  personal:
    block: []
    warn: [secrets, "severity>=high"]
  team:
    block: [secrets, "severity>=critical"]
    warn: ["severity>=high", standards, design-conformance]
  business-critical:
    block: [secrets, "severity>=high", standards, stale-scan]
    warn: ["severity>=medium", design-conformance]
    approval:
      required: true
      count: 1
      expires_after: 90d
settings:
  stale_scan_after: 30d
  waiver_max_age: 90d
```

- Evaluation is a pure function of policy version, findings and app facts, so any past decision can be reproduced.
- The conditions are a small fixed grammar. Policies cannot run code.
- An unknown check name is an error, not a skip.
- Any reviewer or admin can approve. Naming a team waits until teams have members.
- Nobody can approve their own release, accept a known problem for themselves, or override a block on their own deployment, unless an admin allows it for the organization. It's off to start with, and each time it happens the activity log says so. Reviewers and admins can decide on their own request for a new app either way.
- A finding that the AI review ruled out still blocks a release until a reviewer agrees that it's not a problem.
- Approval applies to one commit. A new commit needs a new evaluation, and a new approval if the policy requires one.
- Nobody approves their own request. Lowering an app's risk tier needs a reviewer.
- Publishing shows which apps would change outcome first.

**Enforcement.** Palouse posts a "Palouse release rules" check on each commit. It only stops a merge if the repository requires that check, so Palouse shows whether it is required and links to the setting. For apps with no repository, enforcement is the approval queue and events.

### Asking for a new app

Anyone can ask for an app before it's built. A reviewer or an admin accepts it with a risk tier, asks a question or declines it, and can change that until the app is added. They can decide on their own request, and the record says so. Members see only their own requests. Accepting one never approves a release. A link to a ticket is optional, and Palouse never opens it.

### Environments and deployments

The design was approved on 2026-12-26 and isn't built yet. The work is in [#110](https://github.com/StudioPalouse/Palouse/issues/110) to [#119](https://github.com/StudioPalouse/Palouse/issues/119).

- **Environments:** development, test and production, with the company's own names. None is required, so an app can go straight from development to production or be built in production.
- A pipeline asks Palouse whether a commit may go to an environment, and reports how it went. GitHub Actions and Azure DevOps come first, and any pipeline that can run `curl` works.
- A failed rule is only recorded in development, warns in test and blocks in production. An admin can change production to warn, and then a missing approval only warns too.
- **When Palouse can't be reached,** the deployment stops. An admin can let an environment go ahead. The pipeline holds its own copy of that setting, so anyone who can edit the pipeline can change it. Palouse shows when the two differ and can't prevent it. A deployment that went ahead never counts as approved. A token that expired or was removed always stops the deployment.
- **Overrides:** a reviewer or an admin can let one commit into one environment once, within an hour, with a reason and a recent sign-in. It isn't an approval, and the findings stay open.
- What's live, and which stage an app is in, are worked out from these records and never typed in.
- Palouse knows the commit that the pipeline named. It can't prove that the deployed files came from it.
- Retiring an app records the steps. Palouse never takes anything down.

## 9. Design systems

A company sets up its design system once in Palouse, then points every build agent at it. Agents get the same tokens, components and usage rules whichever tool they run in.

**Set it up** from any mix of:

- W3C design tokens JSON.
- An npm component package. Palouse reads the tarball's type declarations to list components and never installs or runs it.
- A built Storybook, by URL or upload. Palouse reads its component and docs manifests for props, examples and usage notes, and links each component back to its story.
- A starter set, for companies that don't have a design system yet. It has accessible tokens and usage rules that can be edited in Palouse.

Published versions are immutable. Teams can follow the latest version or pin one.

**Storybook.** It stays the place where components are documented and tested, and Palouse doesn't copy that. Storybook's manifest format isn't a public API, so the reader sits behind an adapter, is tested against pinned Storybook versions, and falls back to the npm package when it meets a format it doesn't know. If a team runs Storybook's own MCP server, Palouse can include its address in the build context so agents use both. Storybook URLs go through the same guarded client as section 7.

**Deliver it** in two ways:

- **MCP**, for agents that support it. Agents look up only the tokens or components they need.
- **Files**, for tools that don't: `CLAUDE.md`, `AGENTS.md`, Cursor rules, and a block of text to paste into a hosted builder's project instructions.

**Check it:**

- **Conformance:** flags hardcoded colors and spacing that should be tokens, and components that duplicate or bypass the library. Suggests the nearest token.
- **File export:** generated from the design system, building standards and policy for the app. Generated text sits between markers, so hand-written content is preserved. The same inputs always give the same output, and Palouse flags repositories whose copy is out of date.

## 10. Building standards

The app shows standards as **Policies**, because that is what companies call them. Today they are plain text that admins edit, members read and anyone can copy for a coding agent. New organizations start by choosing from a few examples. Versions, checks and the rest of this section come in milestone 4.

Standards tell builders and their agents how things are done here: which sign-in service to use, how to connect to internal systems, how to manage users. Policies decide what can ship. The two work together but are edited separately.

```yaml
id: authentication
title: Sign-in and sessions
applies_to:
  tiers: [team, business-critical]
use:
  - name: Microsoft Entra ID
    package: "@azure/msal-react"
avoid:
  - name: Homemade password login
guidance: |
  Use Entra ID for anyone inside the company. Don't create a users table with passwords.
  Ask IT for an app registration before you start.
owner: identity-team
checks:
  - forbid_package: [passport-local, bcrypt]
```

- Starter topics: authentication, user management, internal integrations, data storage, secrets, hosting, logging, and email. Companies can add their own.
- `applies_to` narrows a standard by risk tier, team, builder tool or data classification.
- **Checks are optional.** A small fixed set (require or forbid a package, import or host) turns a standard into findings with the category `standards`. Policy then decides whether those findings warn or block. Standards without a check are guidance only, and the UI says so.
- Members can propose a change, and so can a coding agent over MCP when an admin allows it. A proposal has no effect until an admin publishes it, with a diff, and it goes in the audit log. A waiting proposal is untrusted text, and is never sent to other agents.
- Guidance can name internal systems, but the editor refuses to save anything that looks like a secret.

### Build context

An agent makes one connection and asks one question: what should I know before building this? `get_build_context` returns the design system, standards and policy that apply to an app, or to a tier and team when the app isn't registered yet. It is short, names the version of each part, and points to the other tools for detail.

## 11. Collaboration and mobile

Reviewers and builders work together in Palouse, often from a phone.

- Every review task works on a phone from 360px wide: see what needs you, read a finding, comment, approve or decline, and check an app or standard. Tables become lists, and nothing scrolls sideways except code.
- On a phone the sidebar becomes a dark bar at the bottom. Touch targets are at least 44px and text inputs are 16px.
- Policy, standards and design system editing is built for larger screens. Phones can read them and approve changes.
- Comments on findings, apps and approvals, with mentions. Builders can ask a question or say a fix is ready without leaving the page.
- Notifications inside Palouse first, then by email, then web push. They're kept for 90 days. Palouse is an installable web app, and there is no native app in v1. Messages say what needs attention and link in, but leave out secrets and code.
- Approving a business-critical release needs a recent sign-in, on any device.
- Every milestone demo includes the phone layout, and CI runs the main flows at phone size.

## 12. IT tool integrations

IT teams already run their work in Zendesk, ServiceNow and similar tools, so Palouse feeds those queues.

- **Open a ticket** from a finding, app or approval, or automatically by rule, for example for every critical finding on a business-critical app.
- **Stay in sync.** Ticket status and assignee show in Palouse. When a finding resolves or an approval is decided, Palouse updates the ticket.
- **Palouse stays the record for decisions.** Closing a ticket never resolves a finding, grants a waiver or approves a release.
- One finding has at most one open ticket per provider, and retries don't create duplicates.
- Tickets carry the title, severity, app, owner and a link. They never contain secrets or code.

**Systems come from here too.** Patch first, then ServiceNow, can be the source of the systems list described in section 2. Patch stays editable only in Patch, and Palouse stores its ids in `external_refs`.

All ticket providers use one interface: create, update, read status, receive webhook. Zendesk comes first, then ServiceNow, then Jira Service Management. These connectors are part of core, so a new customer can connect the tools they already use on the first day. Webhooks cover everything else.

## 13. API

REST under `/api/v1`, with OpenAPI at `/api/v1/openapi.json`. Session cookie or bearer token.

**Tokens** have one scope: `read` (the default), `write`, or `build-context`, which reads only the standards. The routes each one opens are listed in `apps/server/src/token-routes.ts`, and a route that isn't listed is closed to them. None opens anything that approves, waives, publishes, manages people or makes tokens, and a token can't lower a risk tier. Tokens last a year at most, making one needs two-step sign-in and a recent code, and only a hash is stored. Issues that need another scope add it, such as sending scan results or usage.

| Area | Routes |
|---|---|
| Apps | `GET, POST /apps`, `GET, PATCH, DELETE /apps/:id`, `POST /apps/:id/source` (upload) |
| Requests | `GET, POST /requests`, `GET, PATCH /requests/:id`, `POST /requests/:id/answer`, `POST /requests/:id/decision`. Closed to tokens. Pass its id to `POST /apps` to link the app |
| Deployments | `POST /deployment-checks`, `POST /deployments`. For a pipeline's own token, which can do nothing else |
| Scans | `POST /apps/:id/scans`, `GET /scans/:id` |
| Notifications | `GET /notifications`, `POST /notifications/read` |
| Fix prompt | `GET /apps/:id/fix-prompt`: open findings, or one of them, as text for a coding agent. Holds no secret values and no code |
| Findings | `GET /findings`, `GET /findings/:id`, `POST /findings/:id/waivers`, `POST /findings/:id/state` |
| Policies | `GET, POST /policies`, `POST /policies/:id/preview`, `POST /policies/:id/publish` |
| Approvals | `GET, POST /approvals`, `POST /approvals/:id/decisions` |
| Design systems | `GET, POST /design-systems`, `GET /design-systems/:id/export/:format` |
| Standards | `GET, POST /standards`, `POST /standards/:id/publish`, `GET /build-context` |
| Comments | `GET, POST /comments`, `PATCH /comments/:id` |
| Tickets | `GET, POST /tickets`, `POST /hooks/tickets/:provider` |
| Systems | `GET /systems`, `PATCH /systems/:id` (rename, or combine two) |
| Repositories | `POST /repo-inspections`. Pass its id to `POST /apps` or `PATCH /apps/:id` to link the repository |
| Connections | `GET /connections`, `POST /connections/github`, `GET /connections/:id/repositories`, `DELETE /connections/:id`, `POST /hooks/github`, `POST /hooks/gitlab` |
| Events | `GET /events`, `GET, POST, DELETE /webhooks`, `POST /webhooks/:id/test` |
| Organization | `PATCH, DELETE /organization`. Turning the AI review on or off needs an admin |
| Tokens | `GET, POST /tokens`, `DELETE /tokens/:id` |
| Audit | `GET /audit`, `GET /audit/verify` |

### Admin portal

The people at Studio Palouse who run the hosted version look after customers at admin.palouse.ai. Self-hosted installs don't run it.

- It's the same image started as a different server, with a database login of its own. The server that customers reach has no way to see across organizations.
- Staff accounts are separate from customer accounts. Two-step sign-in is always required, and every change needs a recent sign-in or code.
- It shows organizations, people, how many apps they have, and whether scans worked. The database refuses it findings, code, and app and repo names.
- Staff can suspend an organization and open it again, restore a deleted one, release an email domain, reset someone's two-step sign-in, and sign someone out. Each needs a reason, which is kept in the staff log. The customer's activity log says that Palouse Support did it.

### Events

`app.registered`, `app.updated`, `scan.completed`, `scan.failed`, `finding.opened`, `finding.resolved`, `policy.violated`, `approval.requested`, `approval.decided`, `comment.created`, `design_system.published`, `standard.published`.

Events are written in the same transaction as the change they describe, then delivered at least once with retries. Payloads are versioned and signed with HMAC-SHA256 over a timestamp and the body. They never contain secrets or source code.

### MCP server

At `/mcp`, streamable HTTP, calling the same core services as REST.

| Tool | Scope |
|---|---|
| `register_app`, `request_scan` | write |
| `get_app`, `list_apps`, `get_scan_results`, `get_finding` | read |
| `get_policy` (rules for a tier, in plain language) | read |
| `get_build_context` (start here: design system, standards and policy that apply) | read |
| `list_components`, `get_component`, `get_tokens` | read |
| `list_standards`, `get_standard` | read |
| `add_comment` | write |
| `suggest_standard_change` (waits for an admin) | suggest, off by default |

Builders can connect with a **build context** scope that reads only design systems, standards and policy, not findings or the app list.

There are deliberately no tools to approve, waive, publish, or change policy, standards or design systems, so an agent cannot approve its own work or rewrite its own rules. It can suggest a change to a standard, which does nothing until an admin publishes it. Text from scanned code is returned as marked, untrusted data, because it may contain prompt injection.

## 14. Threat model

| Threat | Mitigation |
|---|---|
| Malicious repository exploits a scanner | Isolation in section 4, pinned scanner versions and digests, no credentials in the scanner |
| Archive attack (zip bomb, path traversal, symlink) | Limits and path checks before anything is written |
| Scanned code leaves the scanner | No network. An automated test tries HTTP, DNS and the private network |
| One tenant reads another's data | Scoped core services, composite foreign keys, row-level security, a cross-tenant test for every route |
| URL check used to reach internal services (SSRF) | Address blocking, DNS pinning, redirect rechecks. The checker runs without database credentials |
| Webhook URL used for SSRF | Same guarded client |
| The admin portal is used to reach every customer | A separate server, accounts and database login. Two-step sign-in, no access to findings or code, and every change is in the customer's own log |
| Someone connects a GitHub account that isn't theirs | Signed state tied to the person who started, and an ownership check with GitHub |
| A repository written to mislead or slow the reader | Size and count limits, hidden characters removed, results are suggestions a person confirms |
| Stolen Git credentials | GitHub App tokens are short-lived and minted per job. Stored secrets are encrypted with a key held outside the database |
| Forged inbound webhooks | Signature check and replay protection |
| A leaked secret is leaked again by Palouse | Taken out inside the scanner, before anything is stored, logged or sent. Findings are matched by rule, file and the code around the secret, never its value |
| XSS from code snippets or SARIF | Rendered as text, never HTML. Strict content security policy |
| A repository tells the AI review what to say | Repository text is marked as data, the model has no tools, and its answers are checked against the code. Ruling something out needs real code as proof, never a comment. An evaluation app plants such text |
| Code sent to Anthropic holds a secret | Known secrets and setting values are taken out in the scanner. A secret that Gitleaks misses would be sent, and the policy page says so |
| Prompt injection through findings | Untrusted text marked, no approval tools in MCP, write scope opt-in |
| A tampered standard or design system misleads every build agent | Only admins publish, with a diff, immutable versions and an audit entry. Suggestions from agents are marked, limited, and kept from other agents until then. Text imported from Storybook or npm is marked as untrusted until an admin publishes it |
| Ticket tool account is over-privileged or leaked | Narrow OAuth scopes, encrypted credentials, signed inbound webhooks. Inbound data can only change ticket status |
| A leaked API token | Read-only by default, an expiry, no way to approve or manage people, removed by its owner or an admin, and a fixed start that secret scanners can recognize |
| Lost or borrowed phone | Recent sign-in for approvals, sessions can be revoked, notifications leave out sensitive detail |
| Builder evades policy | Approval tied to a commit, tier changes audited, no self-approval unless an admin allows it, failed scans never pass |
| Insider edits the audit log | Insert-only role, hash chain, verification endpoint |
| Compromised dependency or scanner release | Lockfile, pinned digests, updates reviewed by pull request |

**Out of scope for v1:** runtime monitoring, penetration testing, discovering apps nobody registered or connected, and a compromised host or database superuser.

## 15. Hosting

The same image runs in both places, and only configuration differs.

- **Self-hosted:** `scripts/setup.sh` makes the passwords, then `docker compose up` starts `db`, `server`, `scanner` and `scanner-db`. See [docs/self-hosting.md](docs/self-hosting.md).
- **Hosted:** Fly.io organization `palouse`, region `sjc`, following Patch. One app machine that stops when idle, one small self-managed Postgres machine, manual backups for now to keep costs down, and scan machines that exist only while scanning. Test at `test.palouse.ai` and production at `app.palouse.ai`, open to anyone with a work email. The first person from a company creates its organization, and later ones ask to join. Self-hosted installs stay by invitation unless `PALOUSE_SIGN_UP=open`. See [docs/operations.md](docs/operations.md).

Scans and background jobs run inside the app machine at first, to save cost. The machine doesn't stop while one is running or due within five minutes.

**Background jobs** run one at a time. One that fails is tried five times, after 1, 4, 16 and 64 minutes, and then shows as failed in the admin portal. What a job changes in the database is saved together with it being done, so a stop halfway never does that work twice. Scheduled work adds one job for each due time, however many servers run, and a server that was off finds it when it starts. On the hosted version, a small Fly machine opens the site every hour, so scheduled work can be up to about an hour late.

## 16. Licensing

- Everything outside `/ee` is AGPL-3.0. `/ee` is source-available under a commercial license, drafted in [ee/LICENSE](ee/LICENSE) and not in force until counsel approves it. Copyright Studio Palouse.
- Outside contributors sign the [contributor license agreement](CLA.md) on their first pull request. It's a license grant, not a transfer of copyright, and it covers both the AGPL core and `/ee`. Like `ee/LICENSE`, it's a draft until counsel approves it.
- `/ee` in v1: SSO/SCIM, fine-grained RBAC, compliance report export.
- License tiers are checked offline with a signed license file. An expired license turns `/ee` features off and never blocks core or hides data.
- Core is useful alone: registry, scans, policy, approvals, audit log, design systems, building standards, comments, IT tool and Patch connectors, MCP and webhooks.

## 17. Assumptions

Change any of these by commenting on this file.

1. English-only UI in v1. Light and dark themes.
2. Core has three fixed roles. Custom roles are `/ee`.
3. Source is never stored after a scan. Findings keep at most a few redacted lines.
4. Scans run on push to the default branch, on pull requests, on demand and nightly for dependency data. Automatic scans leave out the AI review unless an admin turns it on for pushes to the default branch.
5. Default policy is the YAML in section 8.
6. The hosted version is not multi-region, and carries no compliance claims in v1.
7. No telemetry from self-hosted installs.
8. Email goes through Resend when hosted and SMTP when self-hosted.
9. Billing is not part of v1.
10. No native mobile apps in v1.

## 18. Open questions

| Question | Needed by |
|---|---|
| Legal review of the draft `/ee` license | Before `/ee` has any code |
| How should a shared library of reusable code relate to the design system? [#103](https://github.com/StudioPalouse/Palouse/issues/103) | Before the components part of milestone 4 |
| Does the lifecycle match how companies work, and what can each app builder tell us? The design is approved, and three to five conversations with IT people are still to come. [#104](https://github.com/StudioPalouse/Palouse/issues/104) | Before the timeline is built |
| Can Azure DevOps sign in without a stored key, and how does Palouse hear about a deployment that went ahead while it was down? [#112](https://github.com/StudioPalouse/Palouse/issues/112) | Before pipelines can connect |
| What happens to the names in audit events from before people were kept as ids? They stay for now. [#87](https://github.com/StudioPalouse/Palouse/issues/87) | Before one person's data can be erased |
| Shared sign-in between Palouse and Patch | After v1 |
