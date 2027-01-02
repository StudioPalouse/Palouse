# Palouse v1 specification

Palouse is an open-core control plane for the software a company runs on: the apps it builds with AI app builders, coding agents and low-code tools, and the systems it buys. IT and security teams use it to inventory, scan and govern those apps, and to keep one list of systems with their owners, vendors and support routes. The people who build apps, and their coding agents, use it to get the company's design system, building standards and rules before they start, so apps come out consistent and get approved faster. Everyone else uses it to look up a system, get help with it and ask for new tools.

Palouse does not generate or host apps.

Status: approved. The build order is in [docs/milestones.md](docs/milestones.md), and the visual language is in [docs/design-system.md](docs/design-system.md).

## 1. Users

| User | Needs |
|---|---|
| IT admin (primary) | Know what exists, who owns it, what data it touches and whether it is safe to run |
| Security reviewer (primary) | Triage findings, decide on releases, and prove what was decided and why |
| Builder | Know the rules before building, see what blocks a release and how to fix it |
| System owner | Keep their system's page right, say when it's down, and review what people submit for it |
| AI council member | Decide which AI tools the company may use, with the risks in front of them |
| Everyone else | Find out what a system is for, who owns it and whether it's down, get help, and ask for an app or an AI tool |
| Coding agent or assistant | One place to ask how we build here: design system, standards and policy. Register an app, fetch scan results, look up systems and owners |

IT and security run Palouse. Everyone else in the company can use it.

## 2. One product, with modules

Palouse has one sign-in, one database and one list of systems. Apps, findings, policies and requests for new apps are always there. The rest are modules that an admin turns on for the organization.

### Modules

| Module | What it adds |
|---|---|
| **Systems** | Details for each system: description, category, lifecycle, criticality, owners, support route, status updates, logo, and renewal date, cost, seats and contract link. The starter catalog, and Microsoft Entra import |
| **Services** | Outside providers such as payroll or banking, listed apart from systems |
| **Vendors** | A record for each vendor with a contact, status page and security page. Without it, systems still show the vendor's name |
| **Use cases** | What the business uses each system for |
| **Artifacts** | Flows, forms, bots and reports built on the company's platforms |
| **Security incidents** | Incidents, with the impact on each system and what the vendor said |
| **AI governance** | AI tool requests, the AI council, and the list of AI tools with what each may be used for |

- Organizations that exist today start with every module off, and Palouse works for them as it does now. New ones choose during setup.
- With every module off, the Systems page still lists the names of systems and the apps that use them, because apps link to systems either way.
- When a module is off, its API routes answer 404, and it's gone from navigation, search and MCP. Its data stays, and comes back when the module does. Every module works without the others. What they share comes with any of them: Home, search, People, Teams, and import and export. Agents can always connect, because how to build here is there without any module.
- With Systems off and another module on, a system still has a page, because an artifact or an AI tool can be linked to it. An admin can still add one, from the page that needs it. Systems are left out of navigation, counts and search then. Connected agents can still look them up, as the other records refer to them.
- A module is offered only once it does something, so setup and settings list the ones that are built.
- Modules are part of core. Only an admin can turn one on or off, with a recent sign-in, and the activity log records it.

### Where the systems list lives

An organization has one list of systems, and picks where it's kept:

- **In Palouse,** with vendor, owner and support details, when the Systems module is on.
- **In an outside tool** such as ServiceNow. Palouse then keeps only names, the tool's ids and links to apps. Vendor, owner and support details stay in that tool, and names are changed there. The Systems module can't be on at the same time.

An organization that uses neither keeps the simple list of names it has today.

Either way, Palouse adds the link between an app and a system: which apps use it, how sensitive the data is, and whether that was found in the code or entered by a person. A system's page lists the apps that depend on it.

### How the parts connect

- **Systems named by a scan or an app form** arrive with only a name. They start as a system, active, with medium criticality and no owner, so they show under "Needs attention" on Home.
- **Combining two systems** moves everything that belongs to the one that goes: app links, owners, status updates, logo, use cases, artifacts, incident impacts, AI records and requests. Where both have a value, the one that stays keeps its own, and blanks are filled from the other. For how sensitive the data is, AI risk level and AI capability rulings, the stricter one wins. For usage on the same day, the one that stays wins. Cost moves together with its currency and period.
- **Cost, seats and the contract link** go only to admins, reviewers and that system's owners. `packages/core` leaves them out for everyone else, on the page and in lists, exports, the API and MCP. MCP never gives out the contract link, and the activity log says only that it changed.
- **Deleting a system** is refused while an app or an artifact depends on it, including a retired app. The message names them.
- **An artifact is a light record.** It has a "Register as an app" action that opens the app form with its details filled in. Once the app is saved, the artifact links to it. Apps themselves are never artifacts, so "app" isn't one of the artifact types.
- **An artifact's environment is a label** that someone typed in. It has nothing to do with the environments in section 8, which come from pipelines.

### Who can do what

Three roles are set on the Members page: member, reviewer and admin. Two more kinds of access come from a list and aren't roles:

- **System owner:** someone named in a system's owners list who has a sign-in here. Being named as any of the four kinds of owner (business, technical, admin, champion) gives the same access, to that system only. It ends when they're taken off the list or leave the organization.
- **Council member:** someone named in a stage of the AI council.

Everyone can do what a member can. An empty cell means no.

| | Member | System owner, on their system | Council member | Reviewer | Admin |
|---|---|---|---|---|---|
| **Systems and services** | | | | | |
| See systems, services, vendors, people, teams and incidents, and export them | Yes | Yes | Yes | Yes | Yes |
| Rename or combine systems | | Rename | | Yes | Yes |
| See when a system renews and its notice days | Yes | Yes | Yes | Yes | Yes |
| See its cost, seats and contract link | | Yes | | Yes | Yes |
| Edit details, support route, renewal, cost and logo | | Yes | | | Yes |
| Name and remove owners | | Yes | | | Yes |
| Post and remove status updates | | Yes | | | Yes |
| Add systems, from the form or the starter catalog | | | | | Yes |
| Delete systems | | | | | Yes |
| **Vendors, people and teams** | | | | | |
| Add a person or a team by name while filling in a form | Yes | Yes | Yes | Yes | Yes |
| Edit or delete people and teams | | | | | Yes |
| Add, edit or delete vendors | | | | | Yes |
| **Use cases and artifacts** | | | | | |
| Submit one | Waits for review | Added at once | Waits for review | Waits for review | Added at once |
| Change or delete one | Their own, until it's approved | Yes | Their own, until it's approved | Their own, until it's approved | Yes |
| Approve or decline one | | Yes | | | Yes |
| **Security incidents** | | | | | |
| Add, edit or delete an incident | | | | | Yes |
| Record the impact on a system | | Yes | | | Yes |
| **AI governance** | | | | | |
| See AI tools and what each may be used for | Yes | Yes | Yes | Yes | Yes |
| Ask for an AI tool | Yes | Yes | Yes | Yes | Yes |
| See AI tool requests, so nobody asks for the same tool twice | Yes | Yes | Yes | Yes | Yes |
| Decide on a stage | | | Stages they're in | | When the stage has nobody else |
| Edit a tool's AI details, capabilities, usage and rollout | | Yes | Yes | | Yes |
| Change the council | | | | | Yes |
| **Organization** | | | | | |
| See the activity log | | | | Yes | Yes |
| Import, connect Microsoft Entra, change modules | | | | | Yes |

- Access is checked in `packages/core` on every call, never only in the interface.
- **Two-step sign-in** is required for council members, as it already is for admins and reviewers, because they decide who gets company data.
- **Submissions** wait for an owner of the artifact's system, or of any system a use case is linked to. If nobody with a sign-in owns one, they wait for an admin. Everyone can see that one is waiting. A declined one is visible only to its author, on every page and in search, and the author can change it and send it again.
- **A token never approves.** What an owner or an admin submits with a token waits for review like anyone else's.
- **AI tool requests** are open for everyone in the organization to read, unlike requests for apps, where members see only their own. People don't decide on their own request, unless they're the only admin and nobody else can. A stage with nobody left to review falls back to the admins. Being an admin or a reviewer doesn't give someone a place in a stage.
- **People and teams:** a person who is a member, or who owns an app or is named on a request for one, can't be deleted until that's changed. A request that's been decided on doesn't count, and loses the name. Deleting a team leaves its people and apps without one.

### Navigation

The menu has the same areas whatever is on. An item shows when its module is on, and an area when it has at least one item. With any module on, the home page is Home and Apps moves to `/apps`. With every module off, Apps is the home page. Older links keep working.

**Desktop sidebar**

| Area | Items |
|---|---|
| (no heading) | Home (any module) |
| Review | Requests, Incidents, Activity (admins and reviewers) |
| Build | Apps, Findings, Policies |
| Manage | Systems, with AI tools under it, then Artifacts, Services, Vendors, Use cases. All are modules |
| Organization | Teams (any module), People, Settings |
| At the bottom | Switch organization, User settings |

**People** has two parts: everyone who's listed, and the members who can sign in. With every module off there are only members.

**Phone bar,** which has room for six:

| Modules on | Bar |
|---|---|
| None | Apps, Findings, Requests, People, Activity (admins and reviewers), Account |
| Any | Home, Apps, Findings, Systems (if on), Requests, More |

**More** is a page that lists everything else under the same headings as the sidebar.

- **Search** opens from the page header, beside notifications, on every size. It covers apps, findings, requests, systems, services, vendors, people, teams, use cases, artifacts and incidents, and only what the person may open.
- **Owners who leave:** when an admin removes a member, Palouse keeps the date and shows the apps they own, so the admin can hand them over right there or skip it. Other admins are told how many still need an owner, and Apps has a filter for them. Someone who left the company and wasn't removed here can't be told apart yet.
- **Still needed?** Each app has a date by which someone says that it's still needed: every 90 days for business-critical, 180 for team and 365 for personal, unless an admin changes that. The owner is asked two weeks before, on the day and a week later. All admins are asked from the start if nobody who can sign in owns it, and otherwise with that last one. The first answer settles it for everyone. Only the owner or an admin can answer, never an agent or a token, and Palouse never retires an app or picks an owner by itself. Changing the tier or the days never leaves anyone less than two weeks.
- **Requests** lists requests for apps and for AI tools together, with a filter for each kind and for what's waiting on you. Members see their own requests for apps and everyone's requests for AI tools. Without AI governance it has only requests for apps.
- **Settings** has Modules, which starts closed and says what is on, AI council, and Import and export. **User settings** has Connected agents, and is called Account in the phone bar.
- **Home** shows systems with an open problem, open incidents, what renews in the next 90 days or is overdue with the vendor's contact beside it, what waits for your review, what has no owner, counts for each part, and, for admins, the getting-started checklist. Recent activity shows only to people who may read the activity log.

**Addresses.** New pages live at `/requests`, `/services`, `/vendors`, `/use-cases`, `/artifacts`, `/incidents`, `/ai-tools`, `/people`, `/teams`, `/search`, `/import`, `/council` and `/more`, after the organization's name. Those words can't be an organization's address, so one that already uses one gets a new address when this ships, such as `teams-2`.

### Names in the interface

| Say | For | Not |
|---|---|---|
| AI review | The optional step that sends code to an AI model | Anything the council does |
| AI council, stage, decision | People deciding on AI tools | "AI review" |
| Risk tier | Apps: personal, team, business-critical | AI tools |
| Risk level | AI tools: low, medium, high | Apps |
| Connected agents | Assistants and coding agents signed in over MCP | "Connected apps", since apps are what a company builds |

## 3. Architecture

TypeScript end to end, with Postgres as the only stateful service. The one exception is four of the scanners, which are existing third-party binaries.

| Layer | Choice | Why |
|---|---|---|
| Runtime | Node, pnpm workspaces | One language from the database to the page |
| HTTP | Hono with Zod-validated routes, OpenAPI generated from the schemas | One schema for API, CLI, MCP and docs |
| Database | Postgres, Drizzle, SQL migrations | Row-level security, and migrations people can read |
| Jobs | Our own tables in Postgres | No Redis, and the queue follows the same row-level security as everything else. pg-boss makes and owns its tables, which doesn't fit that |
| Auth | Better Auth: email and password, API tokens, OAuth for MCP clients | Sign-in only. Organizations and roles are ours, so they follow the same rules as other data. SSO/SCIM added in `/ee` |
| Web | React, Vite, TanStack Router and Query, Tailwind | Typed routes, and a build with no server of its own |
| Scanners | Opengrep, Gitleaks, Trivy, OSV-Scanner, and our own checks | The first four are orchestrated, never reimplemented. Our own checks find what they can't, such as a route with no sign-in check, which takes several files to see |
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
  schemas/    Zod schemas, event types, module names and the starter catalog, shared everywhere
  ingest/     reads repositories and works out what an app is (reads files, never runs them), and reads the app list from Microsoft Entra
  keys/       what keys with full access look like, for the scanner and the URL check
  safe-fetch/ the guarded client: the only way to call an address that a person typed
  url-check/  the check of a live address, which runs in a process of its own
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
 Agents ────────► /mcp ─┘                       ├──► URL checker (egress guarded)
                                                ├──► status checks
                                                └──► webhooks and email
```

The server also makes two kinds of request for the Systems module: site icons, through the guarded client (`packages/safe-fetch`), and Microsoft's own addresses for the Entra import. Icons come only from the websites that an organization's systems and vendors link to, and from those in the starter catalog. `PALOUSE_SITE_ICONS=false` turns them off.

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
| `team` | name, description, external_refs |
| `person` | name, email, job title, team, linked user (optional), when an admin removed them, external_refs. Owners need not have a login. When someone joins with that email address, they're linked and get the access that owning a system gives |
| `app` | name, slug, owner, team, builder_tool, source_kind, deployed_url, deployed_at, risk_tier, status, last_scan_id, when someone has to say it's still needed, external_refs |
| `app_request` | name, purpose, who will use it, owner, systems and how sensitive their data is, ticket link, status (`waiting`, `asked`, `accepted`, `declined`), risk tier once accepted, app once added, version |
| `app_request_event` | request, person, what happened, note, whether they decided on their own request. Insert-only. The audit log leaves the note out, because it can't be erased from there |
| `environment` | kind (development, test, production), the company's own name, what a failed rule does, what happens when Palouse can't be reached. Belongs to the organization |
| `release` | app, commit, scan, rules result |
| `release_decision` | release, environment, answer, reasons, valid until, and any override: who, why, whether it was their own deployment |
| `deployment` | release, environment, decision (none if nobody asked), started by, link to the run, start, end, result, how we know |
| `system` | name, external_refs. One record however the name is typed, and duplicates can be combined. The Systems module adds the fields listed below |
| `app_system` | app, system, classification of the data (public, internal, confidential, regulated), evidence from the code, and whether the last scan stopped finding it. No evidence means a person added it |
| `seen_system`, `seen_host` | app, what the last scan saw in its code: a system with its evidence and whether someone said no to it, or a host that has no name yet with its places. Suggestions only |
| `package_list` | app, scan, when, files whose packages aren't in it and why, whether it was cut short. Only the last good list is kept |
| `app_package` | app, ecosystem, name, version, file, whether the app asks for it itself, whether it's only for development. Goes with its list |
| `system_alias` | system, a host it answers on or a name it had before, so code that uses either is recognized |
| `source_connection` | provider (github, gitlab), installation id, account. GitHub tokens are made when needed and never stored |
| `repo_inspection` | What reading a repository found, kept for a day until someone confirms it. Only the person who asked can use it |
| `app_source` | app, provider's repository id, name, branch, folder, commit, what was detected, when it last got new code. Several apps can share a repository, and one place can't be registered twice |
| `scan` | app, kind (code, url, pull or outside), trigger (a person, new code, a pull request, the schedule or the customer's own scanner), which outside scanner and the hash of its file, commit, upload digest or address, status, scanner versions, database versions, timings, error |
| `scan_run` | scan, tool, version, status, duration, error. The SARIF itself is read once and not kept: it is large, and could hold more of the customer's code than we need |
| `pull_request` | app, number, when it last got new code |
| `scan_finding` | what a pull request adds, apart from the app's findings. Insert-only |
| `finding` | app, fingerprint, rule, tool, severity, category, location, redacted snippet, first seen, last seen, state, what a reviewer said about the AI review ruling it out, and for a standard which version and check |
| `finding_event` | finding, scan, whether it opened, resolved or came back. Changes made by people add an actor and reason |
| `waiver` | finding, kind (accepted for now, or not a problem), how serious it was then, reason, days, requested by, state, who decided, when and why, and expires_at, which the database requires for a problem that was accepted |
| `system_approval` | app, system, how sensitive its data is there, state, who asked and why, who decided, who withdrew it, and ended_at. Only one per app and system counts at a time. Started when a system that needs approval is found or added, and ended when the app stops using it or its data gets more sensitive |
| `policy`, `policy_version` | which version counts now, and each one's YAML, parsed rules, note, author and published_at. Versions are immutable. No row means the default rules |
| `policy_evaluation` | app, scan, what made us look, policy version, the tier's rules, the facts as counts, outcome, results per check. Insert-only |
| `approval_request` | app, scan, commit or upload digest (or, with no source, the address and systems and their digest), risk tier, policy version, requested by, note, state, when it was decided and runs out |
| `approval_decision` | request, reviewer, decision, note, and whether they had asked for it themselves. Insert-only, one per reviewer |
| `design_system_file` | a logo or an icon: kind, SHA-256, bytes, who added it. Insert-only, and the same file is kept once |
| `design_system`, `design_system_version` | name, whether it's the default, which version counts now, and one draft. A version has its tokens, usage rules, components in words, files with a name, purpose and theme, note, author and published_at, and is immutable. A team keeps which one it uses, and a version if it's pinned |
| `conformance_result` | app, scan, design system version, counts, violations |
| `standard`, `standard_version` | topic, title, guidance, approved and avoided choices, required, applies-to, owner. Published versions are immutable |
| `standard_proposal` | suggested content, the version it was based on, reason, who sent it, the agent if there was one, the answer |
| `job` | type, organization (none for Palouse's own work), ids of what it's about, run-at, tries, lease, last error. Scans keep their own queue |
| `comment` | app, finding or approval, author, body, mentions, resolved_at |
| `notification`, `push_subscription` | person, event, channel, read_at, and the id of what it's about. A notification keeps ids and a type, and its words are put together when shown |
| `ticket_link` | finding, app or approval, provider, external id, URL, external status, synced_at |
| `staff.action` | What staff changed from the admin portal, for whom and why. Insert-only. The `staff` schema also holds staff accounts, in copies of the sign-in tables |
| `audit_event` | actor, action, entity, before and after, previous hash, hash. People are kept as ids, never names or email addresses |
| `webhook_endpoint`, `event`, `webhook_delivery` | outbox and delivery log |
| `api_token` | member, name, scope, hash, expiry, last used. Acts as the person who made it, in one organization, with the role they have at that moment. It goes when they leave |

### Tables for the modules

They all exist now. The number is the phase that added each one, from [docs/milestones.md](docs/milestones.md). All have `id` (UUID), `organization_id` and `created_at` unless it says otherwise. All get forced row-level security with the `tenant` policy, and grants to `palouse_app` only.

| Table | Phase | Key fields |
|---|---|---|
| `organization_settings` | 2 | One row per organization: modules that are on, and when the checklist was dismissed. No row means nothing was chosen. It's a table of its own because the admin portal's login can read all of `organization`. People can read the row of an organization they belong to before it's chosen, because the menu depends on it |
| `system`, more fields | 2 | kind (system, service), description, category, vendor name, link, status page, lifecycle (evaluating, pilot, active, sunsetting, retired), criticality (low, medium, high, critical), whether people build on it, support kind (email, form), support contact, support team. Phase 3a adds `vendor_id`, and the vendor name becomes a copy of that vendor's. Later: renewal date, notice days, cost (a whole number of the currency's smallest unit, with its currency and period), seats, contract link |
| `person`, `team`, more fields | 2 | Person: job title, team. Team: description |
| `system_owner` | 2 | system, person, kind (business, technical, admin, champion). Unique on all three |
| `vendor` | 3a | name, name_key, website, status page, security page, contact name, email and phone, notes. Unique on name_key |
| `system_update` | 3a | system, status (operational, degraded, outage, maintenance), message, author. The newest one is the system's status, unless it says operational |
| `system_logo` | 3a | One per system: image type, image, updated at |
| `site_icon` | 3a | One per organization and domain: image type, image, where it came from, fetched at. A row with no image is a failed try. Never shared between organizations |
| `identity_connection` | 3b | provider (entra), tenant id, who connected it, last checked. One per provider. Holds no secret |
| `use_case` | 4 | title, description, business value, status (idea, active, retired), team, review status (pending, approved, declined), submitted by, review note, version |
| `use_case_system`, `use_case_artifact` | 4 | The links. No `id` |
| `artifact` | 4 | system, name, type (flow, form, workflow, bot, agent, report, integration, other), description, link, outside id, environment label, status (draft, active, deprecated, retired), owner, app once registered, and the same review fields as a use case |
| `incident` | 4 | title, description, severity, status (investigating, monitoring, resolved), date, vendor, source link, references, resolved at |
| `incident_impact` | 4 | incident, system, impact (unknown, not affected, affected, mitigated), vendor's response, notes. Unique on incident and system. A new incident for a vendor starts with each of its systems that isn't retired |
| `ai_council_stage` | 5 | name, description, position, rule (any one, everyone), lowest risk level it applies to |
| `ai_council_member` | 5 | stage, member. Goes when the person leaves the organization. People can read their own rows before an organization is chosen, because it decides whether they need two-step sign-in |
| `ai_request` | 5 | title, vendor, link, kind (new tool, feature, agent), system, team, requested by, capability, business case, data, expected users, cost, the answers to seven risk questions, risk level, status (in review, changes requested, approved, rejected, withdrawn), conditions, resulting system, decided at, version |
| `ai_request_step` | 5 | request, stage, position, name, rule, status (waiting, active, approved, rejected), started, finished. Copied from the council when the request is sent, so later changes to the council don't alter it |
| `ai_request_event` | 5 | request, order, step, the name of its stage at the time, person, what happened, comment, conditions, whether they decided on their own request. Insert-only |
| `ai_profile` | 5 | One per system: risk level, approved at, review due, expected users, conditions, notes. Having one is what makes a system an AI tool |
| `ai_capability` | 5 | system, name, ruling (approved, restricted, prohibited), notes, request |
| `ai_usage` | 5 | system, day, active users, licensed seats. Unique on system and day |
| `ai_rollout` | 5 | system, team, status (not started, piloting, adopted, paused), adopted at |
| `agent_connection` | 6 | member, client, name, website, access (read, write), connected at, last used. Unique for each person and client. Ties a signed-in agent to one person in one organization. Goes when the person leaves |
| `jwks`, `oauth_client`, `oauth_resource`, `oauth_client_resource`, `oauth_refresh_token`, `oauth_access_token`, `oauth_consent`, `oauth_client_assertion` | 6 | Better Auth's own tables for OAuth. Like the other sign-in tables they have no organization. Read by the app's login only |

`notification` also gains `use_case_id`, `artifact_id` and `ai_request_id`, and types for submissions (4) and AI tool requests (5).

- **Foreign keys** between these tables include `organization_id`. Where deleting one record only clears a link, core clears that one column in the same transaction and logs it.
- **Deleting an organization** erases all of this with it. A test fills every table and checks that nothing is left.
- **The audit log** holds ids, dates, numbers and values from fixed lists for these records, such as a lifecycle or a severity. For anything a person typed (titles, notes, messages, comments, conditions, contacts, links) it says only that the field changed. Titles and vendor names are looked up when someone reads the log. System and team names are kept in it, as they are today.
- **Fetched site icons** aren't governed data and write no audit event. An uploaded logo does.

### How records behave

**App status** is derived, never edited by hand: `not_scanned`, `scanning`, `blocked`, `needs_review`, `approved`, `scan_failed`, `retired`. A failed scan never counts as a pass.

**Finding state:** `open`, `resolved`, `waived`, `false_positive`, `ruled_out`, `cleared`. `cleared` is for what was found at a live address that the app no longer has: nothing can check it again, so someone who may edit the app puts it away. It never counts as fixed, and opens again if a later check finds it. A guess from the code about security headers is cleared too, once a check has read the live address. Only the AI review sets `ruled_out`, and the finding opens again after a scan that doesn't rule it out. A finding resolves itself only when the tool that reported it runs successfully, could read the file, and no longer reports it. If the repo keeps files out of the download, the scan fails. It reopens if it returns.

**Fingerprints** come from the rule, the file path and the normalized code around the match, not the line number, so findings survive unrelated edits. The same secret found by two tools becomes one finding with two sources.

**Audit log.** The app role can only insert and read. Each event stores the hash of the one before it for that organization, so tampering is detectable. Events hold ids for people, and names are looked up when someone reads the log, so a person can be erased later without breaking the chain. The hash therefore proves which account did something, not what the account was called. Older events still hold names and are kept as they are. This does not stop a database superuser who rewrites the whole chain, and we say so in the docs.

## 6. Ingestion

Pointing at the repository is the main way to add an app. Palouse reads a few files and fills in the details, and a person confirms them.

1. **GitHub** (GitLab later in v1). Paste a link to a public repository, or connect the GitHub App for private ones. The app asks only to read contents, metadata, pull requests and organization membership. It also asks to write checks, which only the job that shows results on a commit uses. An account that hasn't approved that yet is still scanned. An admin or reviewer picks which private repositories become apps, and nothing is read or scanned until then.
2. **CLI or zip.** For code that isn't on GitHub. `palouse push` packs the working tree, respects `.gitignore` and prints what it will send. An app's page takes a zip too. `.env` files are excluded, but their presence is reported. The zip waits on disk until its scan has read it, then goes. Its SHA-256 stays on the scan. An app with a repo is scanned from there and takes no uploads.
3. **Manual registration.** For apps with no exportable source, such as Power Apps, Retool or ServiceNow. Takes a URL, a builder, an owner and the systems it uses. These apps get the external check and a policy questionnaire, and the UI always labels them "URL only", so nobody mistakes that for a source scan. In a risk tier that needs approval, a person can approve one for its address and systems. In other tiers it stays not scanned, and never counts as passed.

**What the repository fills in:**

| Detail | Evidence |
|---|---|
| Name, description | Repository or folder name, GitHub description, `package.json`, README |
| Builder tool | Files and packages the tool leaves behind, and who wrote recent commits. "Not known" when nothing shows it |
| Web address | The website set on GitHub, `CNAME`, `fly.toml`. The person still confirms it may be checked |
| Systems | npm and Python packages, setting names in `.env.example`, and folders such as `supabase/` |
| Owner | Suggested from recent commits, never set without asking |

Risk tier and data sensitivity are always a person's call. Each detected value shows where it was found.

This step reads text through GitHub's API, at one commit, with limits on file size and count. It doesn't clone, unpack or run anything, never opens a real `.env`, and keeps the names of settings but not their values. It covers package lists and example settings only. Scans find the rest.

**Systems found by a scan.** Our own checks also note the packages that the code imports, the names of settings, and the hosts it calls. They note only names, files and lines. An address loses its login, path and query inside the scanner, because those can hold a key. Tests, sample data, documents and links that people click on don't count.

- After the scan, Palouse compares these with the systems it knows and with the hosts the organization has named. A match is a suggestion on the app's page. Nothing is added until someone who can change the app adds it and says how sensitive its data is.
- A "no" lasts until something new points to that system. Removing a system from the app counts as a no.
- When a complete scan stops finding a system, the app's page says so. Only a person removes it.
- Hosts that nobody has named are listed too. Naming one makes it known for every app in the organization, from its next scan.

**Who can connect GitHub.** The installation id that GitHub sends back can be forged, so Palouse also asks GitHub whether the person owns that account before connecting it. Members can add public repositories, but not reach private ones through Palouse.

## 7. Security analysis

Each scanner's output is normalized to SARIF 2.1.0 and then to `finding` rows. The raw SARIF isn't kept (see section 5).

**The customer's own scanners.** A pipeline can send SARIF 2.1.0 from CodeQL, Snyk or another tool, for one app and one commit. The app has to be linked to a repo, and the results have to be about the branch it follows or a pull request.

- The file is untrusted. It's 10 MB at most as sent and 30 MB unpacked. No code in it is kept, and secrets are taken out before anything is stored. For a finding about a secret, the tool's own message isn't kept either.
- Each tool is followed by itself. Only a newer, complete result from the same tool can resolve what it reported. The same file twice changes nothing.
- Missing results, a tool that says it failed, or more results than Palouse keeps (5,000) count as a failed scan.
- Release rules count these findings, and can ask for a tool with `scanner:` and its name, such as `scanner:codeql`. It blocks when the last result is missing, failed or older than `stale_scan_after`. It isn't checked for a pull request.
- What a tool says about a pull request stays with that pull request.
- Suppressions in the file are ignored. A reviewer decides in Palouse.
- Palouse can't tell whether the tool really ran. Whoever holds the token can send false results.

Advice about reliability, such as a missing health check, is a note on the scan and not a finding.

### Rule pack for AI-built apps

| Rule | Detected from source | Detected from the URL |
|---|---|---|
| `palouse/unauthenticated-route` | Next.js, Express, Hono, FastAPI and Flask handlers with no recognized auth check | No |
| `palouse/supabase-rls-disabled` | Tables created in migrations without row-level security, or with an always-true policy | No |
| `palouse/firebase-open-rules` | Firestore, Realtime Database or Storage rules that allow public access | No |
| `palouse/service-key-in-client`, and `palouse/service-key-live` for the URL | Supabase service keys, Google service accounts and live Stripe, OpenAI and Anthropic keys in code that browsers get, and settings named like a secret with a public prefix | Keys in served JavaScript |
| `palouse/wildcard-cors` | Wildcard, reflected, `null` and half-checked origins, worse with credentials. Reads `cors`, Hono, FastAPI, Flask-CORS, headers set by hand, and the settings of Next.js, Vercel and Netlify | `*` or `null` in the response headers of the page. Not reflected origins, because the check never sends one |
| `palouse/security-headers` | Headers that no code or host settings mention, in apps with pages. One finding, always a low guess | Response headers. One finding that lists what's missing, never more than medium |
| `palouse/committed-env-file` | A `.env` file in the repo with at least one value, unless its name says it's an example. Lists the names and never a value. Low when every name is one that browsers get, otherwise medium | No |
| `palouse/unapproved-base-image` | `FROM` lines that build on an image an admin hasn't listed. Off while the list is empty. An image that only the build knows is a note on the scan | No |
| `palouse-standard:` and the kind of check | What an admin asked for in a building standard (section 10) | No |
| `palouse/cookie-settings` | No | Cookies without `Secure`, and sign-in cookies without `HttpOnly` |
| `palouse/no-https` | No | Plain http that isn't sent to https |

**What a scan is told.** Besides the code, a scan gets one settings object: whether to send code back for the AI review, the approved base images, and the kinds and names of the checks in section 10. If it can't read those checks, none of them counts as done. It's the customer's data, so it goes when the job does. A hosted scan gets it in a header, so it stays small.

**Excerpts of settings files.** Lines of a `.env` file around a finding are saved without their values, whether or not a scanner recognized one as a secret.

"No auth" is a judgment, so those findings carry a confidence level. Low-confidence findings never block a release.

Each finding also says whether it may affect the live app: yes, only building or testing, or not known. It comes from reading the code and the npm lockfile, never from running them. It only changes the order. It never changes the severity, hides a finding or counts as a pass, and not known is treated as yes. Supabase publishable and anon keys and Firebase web keys are public by design and are not reported as leaks. A secret key that browsers get is one critical finding, in place of the ordinary leaked secret. If Palouse can't follow the code far enough to know, the finding says so.

### Package lists

After looking for flaws, a scan has Trivy list every package in the lockfiles, offline and without installing anything. That answers "which apps use this?" when a new flaw is announced.

- Trivy reports success when it can't read a lockfile, so the scanner compares its answer with the files that are there. A file that couldn't be read, has no exact versions or has no lockfile is shown as missing, never as empty.
- A scan that can't make a list keeps the last good one, and the app's page says how old that is.
- A search names the apps it can't fully answer for, so "nothing found" isn't mistaken for a pass. A version it can't compare is shown, not left out.
- People see packages only for apps whose findings they can see.
- Each app's list downloads as CycloneDX 1.7 JSON, with what's missing noted in it. It has no licenses, because most can't be read without installing.

### AI review

Runs after the scanners when an admin has turned it on. It asks Claude twice: once to profile the app, follow untrusted input, compare similar handlers and judge flawed packages, and once more to try to disprove each finding. The model gets no tools. Its answer is data that `packages/review` checks:

- A place it names has to exist in the code it was sent, or it's dropped.
- It can't change a scanner's severity. It adds a separate priority: now, soon or routine.
- Findings about building standards aren't sent, so it can't rule them out.
- It can't rule out a leaked secret, a flawed package or anything in a file it wasn't sent. To rule out any other scanner finding, it has to quote a line of code that's really there and isn't a comment.
- Whether our code imports a package is worked out by reading imports, not by the model.
- Findings are "likely" or "unverified". Palouse never runs scanned code, so nothing is "confirmed" by a test.
- An earlier AI finding closes only when the review shows the code that fixed it, or its file is gone.
- A review that fails or is refused makes the scan fail. The scanners' findings are still saved.

Each review records what it read, what it left out, what it ruled out and why, and what it didn't check. `evals/review` compares scans with and without it.

### External check

- Ordinary GET and HEAD requests to the registered host only, with or without `www`, at most two a second, with an identifying user agent. It reads the page, up to 60 scripts the page loads from the same origin, and whether http moves to https.
- It runs when someone asks, and a week after each check. The chain stops when the address changes, or the app is retired, until someone asks again.
- It's a `scan` of kind `url` with a queue of its own. It never changes an app's status, because it says nothing about the code. A scan of the code never closes its findings, and it never closes theirs. Security headers are the one exception: once a check has read the page at the current address, what it says replaces what the code suggests, until the address changes.
- A site that's down, refuses, or sends visitors to another host is a failed check. So is one with a script that couldn't be read, though the rest of what it found is kept.
- `packages/url-check` does the work in a process that `apps/server/src/check-process.ts` starts for each check. It has no settings, so no database login and no keys, and Node's permission model stops it from reading other files, writing or starting programs.
- It never submits forms, guesses paths, uses credentials it finds or queries a discovered Supabase or Firebase project.
- Requests to private, loopback, link-local and cloud metadata addresses are refused. The resolved address is pinned for the request and rechecked on every redirect.
- The person registering a URL confirms they are authorized to have it checked.
- The guarded client that enforces this is `packages/safe-fetch`. Everything that calls an address a person typed uses it: site icons and this check so far. It also refuses Azure's `168.63.129.16`, which looks public.

## 8. Policy

The app calls these **Release rules**, because the page called Policies holds the building standards in section 10. The API and code say policy.

Policies are YAML, validated against a published JSON Schema and versioned. Admins edit them in the UI.

```yaml
version: 1
name: Company baseline
tiers:
  personal:
    block: []
    warn: [secrets, "severity>=high", sensitive-systems, standards]
  team:
    block: [secrets, "severity>=critical", sensitive-systems]
    warn: ["severity>=high", standards, missing-owner, late-review]
  business-critical:
    block: [secrets, "severity>=high", stale-scan, sensitive-systems, standards]
    warn: ["severity>=medium", missing-owner, late-review]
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
- An unknown check name is an error, not a skip. So are an unknown field and a missing tier. `design-conformance` joins the default once [#32](https://github.com/StudioPalouse/Palouse/issues/32) adds that check.
- `standards` counts the findings of section 10, and every check that the last scan couldn't do. One that has no answer is never a pass. An app that no checked standard is for has no result for it.
- `missing-owner` is for an app with no owner, or one whose owner an admin removed. `late-review` is for one that nobody confirmed is still needed, past its date. Both only warn by default, and a pull request has neither.
- An organization has one set of rules. Until an admin publishes some, it has the default above, marked as the default.
- The JSON Schema is at `/api/v1/policy/schema.json`, without sign-in, so editors can check a file.
- A finding with low confidence only warns. A scan that failed, was partial or never ran is never a pass.
- **Passed** means that the rules passed and the tier needs no approval. **Approved** always means that a person approved it.
- Status is worked out when it's read, so a scan that gets too old shows by itself. Each finished scan, change of tier, decision on a finding and decision on a release also stores the rules, the facts as counts, and the result.
- Any reviewer or admin can approve. Naming a team waits until teams have members.
- Nobody can approve their own release, accept a known problem for themselves, or override a block on their own deployment, unless an admin allows it for the organization. It's off to start with, and each time it happens the activity log says so. Reviewers and admins can decide on their own request for a new app either way.
- A finding that the AI review ruled out still blocks a release until a reviewer agrees that it's not a problem. That answer lasts while the finding stays the same, also when a scan skips the AI review. It ends when a later AI review no longer rules the finding out. If the reviewer disagrees, the finding stays open whatever later reviews say.
- Anyone who can see a finding can ask to accept it for a while, or say that it's not a problem. A reviewer or an admin decides, with a recent sign-in for a business-critical app. Accepting it ends by itself, no later than `waiver_max_age`. Saying that it's not a problem lasts while the finding stays the same. Neither covers a finding that got more serious since, and both can be ended early. The finding itself stays as the scans left it, and whether an answer still stands is worked out when it's read.
- An admin can say that a system needs approval. Every app that uses it then needs a reason, and a yes from a reviewer or an admin, also when only a scan found it. `sensitive-systems` counts the ones without a yes. It isn't checked for a pull request, which has no systems of its own. Palouse records the decision. It holds no credentials for these systems, so it can't stop an app from connecting.
- Approval applies to one commit, or one upload, and to the risk tier the app had. A new commit needs a new evaluation, and a new approval if the policy requires one. That it's out of date or ran out is worked out when it's read. The rules are always applied as they are now, so an approval never gets past a block, and stricter rules can ask for another.
- An app with no linked repo and no uploaded code is approved for its address, its systems and how sensitive their data is. A change to any of those ends the approval, and so does adding code, even if its scan fails. Findings at the address still block it.
- Whoever can edit an app can ask. A pull request is approved apart from its branch, because merging makes a new commit.
- Nobody approves their own request. Lowering an app's risk tier needs a reviewer.
- Everyone in the organization can read the rules, as sentences and as YAML, on the Release rules page. Only an admin can change them, with a recent sign-in and a reason, and never with a token.
- Publishing shows which apps would change outcome first, and which ones it can't judge because they have no good scan. The preview runs the same code on the same facts in a read-only transaction, and tells nobody.
- An edit names the version it started from. If someone published since, it's refused and the draft stays in that person's browser.
- Every version is kept. Going back publishes the old text as a new version.
- Publishing works out every active app again and updates its check on GitHub. A pull request keeps the rules it was judged by until new code comes in.

**Pull requests** are judged by the problems they add, compared with the last scan of the branch they go into. What the app already had doesn't count, or a pull request that fixes one of ten problems could never pass.

**Enforcement.** Palouse posts a "Palouse release rules" check on each commit it scans. An app in a folder of a repo has its own, with the folder in the name, because GitHub only looks at the newest check with a name. A public repo gets counts and a link, because anyone can read them. It only stops a merge if the repository requires that check, so Palouse shows whether it is required and links to the setting. For apps with no repository, enforcement is the approval queue and events.

### Asking for a new app

Anyone can ask for an app before it's built. A reviewer or an admin accepts it with a risk tier, asks a question or declines it, and can change that until the app is added. They can decide on their own request, and the record says so. Members see only their own requests. Accepting one never approves a release. A link to a ticket is optional, and Palouse never opens it.

### Asking for an AI tool

Part of the AI governance module. These requests are kept apart from requests for apps in the database, and both show on the Requests page.

1. The person says what the tool is, what it's for and what data it would use, and answers seven questions: personal data, confidential data, whether it can change data, whether it acts on its own, whether customers see it, whether it helps decide about people, and whether the vendor trains on the data.
2. Palouse works out the **risk level** from the answers. High: decisions about people, or acting on its own with the right to change data, or sensitive data where training on it isn't ruled out. Medium: any other yes. Low: the rest.
3. The request goes through the council's stages in order, skipping the ones meant for a higher risk level. A stage needs one approval or everyone's. With no stage that applies, it needs one admin.
4. A council member approves, with conditions if needed, asks for changes, or rejects it. After changes, stages already passed stay passed, and the rest are planned again for the new risk level. If none are left, one admin looks at it again. A decision names the version that was read, so nobody decides on something that changed since. If everyone left in a stage has approved and the person it was waiting for is gone, any of them can move it on.
5. The last approval adds the tool to the list of systems, or uses the one that's there, as a pilot in the AI category. It records what was approved, marks it restricted if there are conditions, and sets a review date a year out. It never lowers a tool's risk level or replaces a date that's there. A feature or an agent needs its system, so it can't be approved while that system isn't listed.

The people whose turn it is, and the person who asked, get a notification and an email. Emails say that something is waiting and link to it. They leave out titles, comments and conditions.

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

**Versions.** An admin works on one draft at a time. Saving names the draft it started from, and is refused if someone saved since. Publishing shows what changes, needs a sign-in from the last 15 minutes and is audited. Published versions are immutable, and the database login of the app can't change one. Going back puts an old version in the draft and publishes it as a new one. Only admins see a draft or a design system that was never published, and agents never do.

**Who gets which.** An organization can have 10. One is the default. An admin can give a team another, and the team follows the newest version or stays on one. An app gets its team's choice, or the default. One function, `designSystemFor`, decides this.

**Tokens** are a color, size, font, weight, duration or number, 500 at most, each with a name, a value, a value for the dark theme if that's different, and what it's for. A color for text can name the colors it goes on, and Palouse says when that's hard to read in either theme. That's advice and doesn't stop publishing. The starter set passes it.

**Components** are described in words: a name, what it's for and how it works, when not to use it, and the plain element it replaces. 100 at most. Palouse keeps no code for them, and tells agents so. Props, examples and links join when they're read from a package or a Storybook. Shared code that agents can copy is #103.

**Logos and icons** are PNG, SVG or WebP files of 1 MB or less, 50 at most, each with a name, a purpose and the theme it's for. A file never changes, and versions name it by id, so taking one out doesn't break an older version. Only admins can get a file that no published version has. Agents get one with `get_design_file` or by its address. An SVG is read strictly: `packages/core/src/svg.ts` lists the elements a drawing needs and refuses everything else, such as scripts, `foreignObject`, event attributes, animations, entities and any reference outside the file. Every image is also served with a policy that lets nothing in it run or load.

**Storybook.** It stays the place where components are documented and tested, and Palouse doesn't copy that. Storybook's manifest format isn't a public API, so the reader sits behind an adapter, is tested against pinned Storybook versions, and falls back to the npm package when it meets a format it doesn't know. If a team runs Storybook's own MCP server, Palouse can include its address in the build context so agents use both. Storybook URLs go through the same guarded client as section 7.

**Deliver it** in two ways:

- **MCP**, for agents that support it. Agents look up only the tokens or components they need.
- **Files**, for tools that don't: `CLAUDE.md`, `AGENTS.md`, Cursor rules, and a block of text to paste into a hosted builder's project instructions.

**Check it:**

- **Conformance:** flags hardcoded colors and spacing that should be tokens, and components that duplicate or bypass the library. Suggests the nearest token.
- **File export:** `AGENTS.md`, `CLAUDE.md`, a Cursor rule and text to paste, made per app from the design system, building standards and release rules for its tier, by the same code as the build context in section 10. They hold no finding and no person. Generated text sits between two markers, and everything outside them is kept. A file with a broken or repeated marker is refused. People copy or download them, or a script gets one from `GET /apps/:id/agent-files/:format`. Adding our part to a file someone has happens in their browser.
- **Old copies:** the first marker holds a hash of the versions the part was made from, and one of its text. A scan reads both from `AGENTS.md`, `CLAUDE.md` and `.cursor/rules`, and the app's page says when a copy is out of date or was changed by hand. A change outside the markers isn't flagged.

## 10. Building standards

The app shows standards as **Policies**, because that is what companies call them. Each one has versions. The list is grouped by topic, and each policy has a page with what to use and avoid, who it is for, its owner, what a coding agent gets and its versions. Admins edit it in a form with fields. Everyone else can suggest a change in the same form. New organizations start by choosing from a few examples.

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
  - kind: forbid_package
    names: [passport-local, bcrypt]
    severity: high
```

- Starter topics: authentication, user management, internal integrations, data storage, secrets, hosting, logging, and email. Companies can add their own. A topic is a few questions and an example beside an empty form, so nothing is stored, shown to others or sent to an agent until someone writes a policy and an admin publishes it.
- `applies_to` narrows a standard by risk tier, team, builder tool, data classification or system. Each of these that's filled in has to fit, and one of the things it names is enough. When something isn't known, such as the builder tool of an app, the answer is "unsure" and never a silent no. One function, `standardsThatApply`, decides this for files, checks and agents.
- **Versions** never change once published. Every change makes a new one, and so does going back. An edit names the version it started from, and is refused if someone published since. A deleted standard keeps its versions.
- **Checks are optional.** A small fixed set (require or forbid a package, import or host) turns a standard into findings with the category `standards`. Policy then decides whether those findings warn or block. Standards without a check are guidance only, and the UI says so.
  - A check is a kind, up to 20 names and a severity. There are no patterns to write, only a star at the end of a package name or at the start of a host. A `require` check is met by one of its names. All the standards of an organization name 500 things at most, because the list goes along with every scan.
  - The scanner looks for them in the code and the lockfiles, like for everything else, and answers for each check whether it could tell. The server knows which standard a check belongs to and writes the finding, so what the scanner sends back can't change what a standard says or how serious it is.
  - Tests, sample data and documents don't count, and neither do packages that only the app's tools bring in. A missing host only warns, because the address can be in a setting that isn't in the code.
  - What can't be told is said: an incomplete list of packages, code in a language that can't be read where the name appears, or something about the app that isn't known and decides whether the standard is for it. It never resolves a finding.
  - A finding names the standard and its version. When the standard changes, is deleted or isn't for the app anymore, its findings close at the next scan, and their history says why.
  - In a pull request, a check that's newer than the scan it's compared with isn't held against the change, and counts as not checked.
  - Before publishing, an admin sees which apps would break the package checks, from the packages of their last scans. For imports and hosts that's only known after the next scan.
- Members can propose a change, and so can a coding agent over MCP when an admin allows it. A proposal has no effect until an admin publishes it, with a diff, and it goes in the audit log. A proposal that was written from an older version is put on top of the live one, so it can't undo what others changed, and parts that both changed are pointed out. A person can have 10 waiting, and an organization 100. A waiting proposal is untrusted text, and is never sent to other agents. Admins get a notification about a new one, and the sender about the answer. One from an agent names the agent and the person it worked for.
- Guidance can name internal systems, but the editor refuses to save anything that looks like a secret.

### Build context

An agent makes one connection and asks one question: what should I know before building this? `get_build_context` returns the design system, standards and policy that apply to an app, or to a tier and team when the app isn't registered yet. It names the version of each part, and points to `get_standard` for detail.

It has the required standards whole, the release rules for the tier in words, systems that need approval, the standards for the systems the app uses, and the design system's usage rules, components and tokens in 9,000 characters at most. The other standards are a title and a line each. It aims for 24,000 characters at most. When it gets too long it's shortened from the bottom, and says what was left out. Required standards are never shortened, so admins get a warning when those alone are too long. A standard that can't be judged, because something about the app isn't known, is included. That goes for a team or a system that isn't in Palouse too, and the answer names those. One function, `writeBuildContext`, writes the text, for the exported files as well.

Published standards are meant to be followed, so this answer says so, unlike the others over MCP, which are marked as information. It also says that the person comes first, and that Palouse checks the result itself.

## 11. Collaboration and mobile

Reviewers and builders work together in Palouse, often from a phone.

- Every review task works on a phone from 360px wide: see what needs you, read a finding, comment, approve or decline, and check an app or standard. Tables become lists, and nothing scrolls sideways except code.
- On a phone the sidebar becomes a dark bar at the bottom, with up to six items and a More page for the rest (see section 2). Touch targets are at least 44px and text inputs are 16px.
- Release rules and design system editing is built for larger screens. Phones can read them and approve changes. Standards can be edited on a phone too.
- Comments on findings, apps and approvals, with mentions. Builders can ask a question or say a fix is ready without leaving the page.
- Notifications inside Palouse first, then by email, then web push. They're kept for 90 days. Palouse is an installable web app, and there is no native app in v1. Messages say what needs attention and link in, but leave out secrets and code.
- Approving a business-critical release needs a recent sign-in, on any device. Declining one doesn't.
- Every milestone demo includes the phone layout, and CI runs the main flows at phone size.

## 12. IT tool integrations

IT teams already run their work in Zendesk, ServiceNow and similar tools, so Palouse feeds those queues.

- **Open a ticket** from a finding, app or approval, or automatically by rule, for example for every critical finding on a business-critical app.
- **Stay in sync.** Ticket status and assignee show in Palouse. When a finding resolves or an approval is decided, Palouse updates the ticket.
- **Palouse stays the record for decisions.** Closing a ticket never resolves a finding, grants a waiver or approves a release.
- One finding has at most one open ticket per provider, and retries don't create duplicates.
- Tickets carry the title, severity, app, owner and a link. They never contain secrets or code.

**Systems can come from here too.** ServiceNow can be the source of the systems list, as described in section 2. The list is then edited only in ServiceNow, and Palouse stores its ids in `external_refs`.

### Microsoft Entra

Part of the Systems module. An admin can connect the company's Microsoft tenant to list the apps people sign in to, and pick which ones to add as systems.

- A Microsoft admin approves Palouse for the tenant, then signs in, so Palouse can check that they administer it. The tenant id that comes back is not trusted until then.
- Palouse stores the tenant id and no secret from the customer. It reads the list only when an admin asks.
- Microsoft's own apps and ones that are switched off are left out. The rest are matched to the starter catalog by name.
- Disconnecting forgets the tenant and keeps the systems. The Microsoft admin removes Palouse's access on their side.
- It's hidden unless `PALOUSE_ENTRA_CLIENT_ID` and `PALOUSE_ENTRA_CLIENT_SECRET` are set.

All ticket providers use one interface: create, update, read status, receive webhook. Zendesk comes first, then ServiceNow, then Jira Service Management. These connectors are part of core, so a new customer can connect the tools they already use on the first day. Webhooks cover everything else.

## 13. API

REST under `/api/v1`, with OpenAPI at `/api/v1/openapi.json`. Session cookie or bearer token.

**Tokens** have one scope: `read` (the default), `write`, `build-context`, which reads only the standards, design system and release rules, or `results:write`, which sends scan results for one app and reads nothing. The routes each one opens are listed in `apps/server/src/token-routes.ts`, and a route that isn't listed is closed to them. None opens anything that approves, waives, publishes, manages people or makes tokens, and a token can't lower a risk tier. Tokens last a year at most, making one needs two-step sign-in and a recent code, and only a hash is stored. Issues that need another scope add it, such as sending usage.

| Area | Routes |
|---|---|
| Apps | `GET, POST /apps`, `GET, PATCH, DELETE /apps/:id`, `POST /apps/:id/source` (upload) |
| Systems in an app's code | `POST /apps/:id/seen-systems/add`, `POST /apps/:id/seen-systems/dismiss`, `POST /apps/:id/hosts` (names a host). Closed to tokens |
| Requests | `GET, POST /requests`, `GET, PATCH /requests/:id`, `POST /requests/:id/answer`, `POST /requests/:id/decision`. Closed to tokens. Pass its id to `POST /apps` to link the app |
| Deployments | `POST /deployment-checks`, `POST /deployments`. For a pipeline's own token, which can do nothing else |
| Scans | `POST /apps/:id/scans`, `GET /scans/:id`. `POST /apps/:id/checks` checks the live address, and `POST /apps/:id/findings/clear` puts away what was found at a removed one. Both are closed to tokens. `POST /apps/:id/results?tool=&commit=&branch=` takes SARIF from the customer's own scanner, only with a `results:write` token for that app. `POST /apps/:id/results/clear` stops using one, and is closed to tokens |
| Notifications | `GET /notifications`, `POST /notifications/read` |
| Agent files | `GET /apps/:id/agent-files`, and `/agents`, `/claude`, `/cursor` or `/paste` after it for one file as plain text. Which copies are in the repo is only for people who can edit the app |
| Fix prompt | `GET /apps/:id/fix-prompt`: open findings, or one of them, as text for a coding agent. Holds no secret values and no code |
| Findings | `GET /findings`, `GET /findings/:id`, `GET /waivers`. `POST /findings/:id/waivers` asks, and `POST /waivers/:id/decisions` and `POST /waivers/:id/end` answer it and end it. All four about waivers are closed to tokens |
| Policies | `GET, POST /policies`, `POST /policies/:id/preview`, `POST /policies/:id/publish` |
| Release rules | `GET /policy`, `GET /policy/versions`, `GET /policy/versions/:version` (0 is the default). `POST /policy/preview` and `POST /policy/versions` (publishes) are for admins and closed to tokens |
| Approvals | `GET /approvals`, `GET /approvals/:id`, `POST /apps/:id/approvals` (asks), `POST /approvals/:id/decisions`, `POST /approvals/:id/withdraw`. Closed to tokens |
| System approvals | `GET /system-approvals`, `GET /system-approvals/:id`, `POST /apps/:id/systems/:systemId/approval` (asks), `POST /system-approvals/:id/decisions`, `POST /system-approvals/:id/withdraw`. `GET, PUT /systems/:id/approval` says how many apps it affects, and turns it on or off (admins). Closed to tokens |
| Design systems | `GET, POST /design-systems`, `GET, PATCH, DELETE /design-systems/:id`, `PUT, DELETE /design-systems/:id/draft`, `POST /design-systems/:id/versions` (publishes), `GET /design-systems/:id/versions/:version`, `POST /design-systems/:id/files`, `GET /design-systems/:id/files/:fileId`, `PUT /teams/:id/design-system`. Later: `GET /design-systems/:id/export/:format` |
| Standards | `GET, POST /standards`, `GET, DELETE /standards/:id`, `POST /standards/:id/versions` (publishes), `GET /standards/:id/versions/:version`, `GET /standards/results` (which apps break each one), `POST /standards/preview` (for admins). `GET, POST /standard-proposals`, `GET /standard-proposals/:id`, `POST /standard-proposals/:id/decline`, `POST /standard-proposals/:id/withdraw`. Tokens can only list the published ones. `GET /build-context?app=`, or `?riskTier=&team=&builderTool=&system=` with `system` as often as needed |
| Comments | `GET, POST /comments`, `PATCH /comments/:id` |
| Tickets | `GET, POST /tickets`, `POST /hooks/tickets/:provider` |
| Systems | `GET /systems`, `PATCH /systems/:id` (rename, or combine two). The Systems module adds the routes below |
| Repositories | `POST /repo-inspections`. Pass its id to `POST /apps` or `PATCH /apps/:id` to link the repository |
| Connections | `GET /connections`, `POST /connections/github`, `GET /connections/:id/repositories`, `DELETE /connections/:id`, `POST /hooks/github`, `POST /hooks/gitlab` |
| Events | `GET /events`, `GET, POST, DELETE /webhooks`, `POST /webhooks/:id/test` |
| Organization | `PATCH, DELETE /organization`. Turning the AI review or a module on or off needs an admin |
| Tokens | `GET, POST /tokens`, `DELETE /tokens/:id` |
| Audit | `GET /audit`, `GET /audit/verify` |

### Routes for the modules

"Token" is the scope that opens a route to API tokens. Everything not marked is closed to them, which covers editing, deleting, reviewing, deciding, naming owners, imports, people, modules and the council.

| Area | Phase | Routes | Token |
|---|---|---|---|
| Search | 2 | `GET /search`. A token doesn't get requests, because the rest of the API doesn't show it those | read |
| Home | 2 | `GET /overview` | |
| People and teams | 2 | `GET /people/:id`, `GET /teams/:id` | read |
| | 2 | `PATCH, DELETE /people/:id`, `PATCH, DELETE /teams/:id` | |
| Systems and services | 3a | `GET /systems/:id`, `GET /systems/:id/updates`, `GET /systems/:id/logo`, `GET /starter-catalog` | read |
| | 3a | `POST /systems`, `POST /systems/:id/updates` | write |
| | 3a | `POST /systems/bulk`, `DELETE /systems/:id`, `POST /systems/:id/owners`, `DELETE /systems/:id/owners/:ownerId`, `DELETE /systems/:id/updates/:updateId`, `PUT, DELETE /systems/:id/logo`, `GET /icons`. Details and the support route go through `PATCH /systems/:id` | |
| Vendors | 3a | `GET /vendors`, `GET /vendors/:id` | read |
| | 3a | `POST /vendors`, `PATCH, DELETE /vendors/:id` | |
| Import and export | 3b | `GET /export/:dataset` (and a blank template) | read |
| | 3b | `POST /import/:dataset`, with a preview that saves nothing | |
| Microsoft Entra | 3b | `GET /integrations`, `POST /integrations/entra/connect`, `GET /integrations/entra/callback`, `GET /integrations/entra/apps`, `DELETE /integrations/entra` | |
| Getting started | 3b | `GET /getting-started`, `POST /getting-started/dismiss` | |
| Use cases | 4 | `GET /use-cases`, `GET /use-cases/:id` | read |
| | 4 | `POST /use-cases`, which always waits for review when a token sends it | write |
| | 4 | `PATCH, DELETE /use-cases/:id`, `POST /use-cases/:id/review` | |
| Artifacts | 4 | As use cases, under `/artifacts` | As use cases |
| Submissions | 4 | `GET /submissions`: what waits for your review | |
| Incidents | 4 | `GET /incidents`, `GET /incidents/:id` | read |
| | 4 | `POST /incidents`, `PATCH, DELETE /incidents/:id`, `PUT, DELETE /incidents/:id/impacts/:systemId` | |
| AI tools | 5 | `GET /ai/tools`, `GET /systems/:id/ai` | read |
| | 5 | `POST /systems/:id/ai/usage` | write |
| | 5 | `PUT, DELETE /systems/:id/ai`, `POST /systems/:id/ai/capabilities`, `PATCH, DELETE /systems/:id/ai/capabilities/:capabilityId`, `DELETE /systems/:id/ai/usage/:usageId`, `PUT /systems/:id/ai/rollouts/:teamId` | |
| AI tool requests | 5 | `GET /ai/requests`, `GET /ai/requests/:id` | read |
| | 5 | `POST /ai/requests` | write |
| | 5 | `PATCH /ai/requests/:id`, `POST /ai/requests/:id/decision`, `/comments` and `/withdraw` | |
| AI council | 5 | `GET /ai/council`, `POST /ai/council/stages`, `PATCH, DELETE /ai/council/stages/:id`, `PUT /ai/council/order` | |
| Connected agents | 6 | `GET /connected-agents`, `DELETE /connected-agents/:id`. Before an organization is chosen: `POST /connected-agents/asking` and `/answer`, for the page where someone allows an agent | |

- **Read tokens reach more than they do today** once a module is on, including vendor contacts and incidents. The Security page and the token form say so.
- **Images and downloads** are plain links, which can't send the header that names the organization. Those `GET` routes also take it as a query parameter, checked against the person's memberships in the same way. A system with no image gets an empty answer (204), and the page shows its first letter.
- **`GET /audit`** takes `about`, a record's id, for the recent activity on that record's page.
- **Body limits:** 256 KB everywhere, except CSV imports (a file of up to 2 MB and 2,000 rows) and logos (256 KB before encoding).
- **An import is all or nothing.** A preview does the same work and undoes it, so it says exactly what applying would do. Rows match on a system's or vendor's name, and on a person's email address or else their name. A name that fits several people is a problem to fix. Blank cells never erase, owners are only added, and cells that a spreadsheet would run as a formula are exported as text.
- **Changing the council or modules** needs a recent code, like other changes to who can do what.

### Admin portal

The people at Studio Palouse who run the hosted version look after customers at admin.palouse.ai. Self-hosted installs don't run it.

- It's the same image started as a different server, with a database login of its own. The server that customers reach has no way to see across organizations.
- Staff accounts are separate from customer accounts. Two-step sign-in is always required, and every change needs a recent sign-in or code.
- It shows organizations, people, how many apps they have, and whether scans worked. The database refuses it findings, code, app and repo names, and everything the modules hold.
- Staff can suspend an organization and open it again, restore a deleted one, release an email domain, reset someone's two-step sign-in, and sign someone out. Each needs a reason, which is kept in the staff log. The customer's activity log says that Palouse Support did it.

### Events

`app.registered`, `app.updated`, `scan.completed`, `scan.failed`, `finding.opened`, `finding.resolved`, `policy.violated`, `approval.requested`, `approval.decided`, `comment.created`, `design_system.published`, `standard.published`.

Events are written in the same transaction as the change they describe, then delivered at least once with retries. Payloads are versioned and signed with HMAC-SHA256 over a timestamp and the body. They never contain secrets or source code.

### MCP server

At `/mcp`, streamable HTTP, calling the same core services as REST.

| Tool | Scope | Module | Status |
|---|---|---|---|
| `search` | read | Any | Done |
| `list_systems`, `get_system`, `find_owner` | read | Systems | Done |
| `get_vendor` | read | Vendors | Done |
| `list_incidents` | read | Security incidents | Done |
| `list_use_cases` | read | Use cases | Done |
| `find_artifacts` | read | Artifacts | Done |
| `list_ai_tools` | read | AI governance | Done |
| `request_ai_tool` | write | AI governance | Done |
| `register_app`, `request_scan` | write | | Milestone 5 |
| `get_app`, `list_apps`, `get_scan_results`, `get_finding` | read | | Milestone 5 |
| `get_policy` (rules for a tier, in plain language) | read | | Milestone 5 |
| `get_build_context` (start here: design system, standards and policy that apply) | read, or build context | Always there | Done |
| `list_components`, `get_component`, `get_tokens` | read | | Milestone 5 |
| `get_standard` | read, or build context | Always there | Done |
| `get_design_file` (a logo or an icon) | read, or build context | Always there | Done |
| `add_comment` | write | | Milestone 5 |
| `suggest_standard_change` (waits for an admin) | suggest, off by default | | Milestone 5 |

A tool whose module is off isn't offered.

**Signing in.** People connect an agent by signing in to Palouse. One page shows the agent's name, the website it comes from or that it chose its own name, and what it can do. They pick the organization there if they have more than one. It gets read access unless they choose more, and the page asks every time an agent signs in. As with making an API token, it takes two-step sign-in and a recent code. API tokens work too, for scripts and for agents that can't sign in. Signing in needs `https`, or localhost.

**One connection, one person, one organization.** The connection is a row of our own (`agent_connection`). Better Auth keeps one piece of text of ours with the person's consent and with every token that follows, and that text names the row. On every call the row is looked up and has to match the token's person and client, and membership, role, two-step sign-in, modules and the organization's state are checked again. So a connection stops as soon as the person leaves, someone disconnects it, the person is signed out everywhere, or the organization is suspended or deleted. The same check refuses a fresh token. Access is the lower of what the token and the row allow, so choosing less later counts for tokens that are already out.

**What's open.** Agents reach only the addresses for signing in, getting, refreshing and ending a token, and registering. An agent that points to a page about itself has it read through the guarded client. One that registers itself can't name addresses for Palouse to call. A token holds no name or email address. It lasts an hour, and an agent that isn't used for 30 days has to sign in again.

**Answers.** Each says that its text was typed by people. Lists come 50 at a time, with where to go on. Anything that looks like a key is taken out. A name that fits several records gets the list to choose from.

**Read-only is enforced in core.** Calls from a read-only connection run in a read-only database transaction, so a write fails even if a tool tries one.

Builders can use an API token with the **build context** scope, which opens only `get_build_context`, `get_standard` and `get_design_file`. It names an app only to someone who has its id or whole name, and never a finding or a person.

There are deliberately no tools to approve, decide, waive, publish, or change settings, policy, standards or design systems, so an agent cannot approve its own work or rewrite its own rules. It can suggest a change to a standard, which does nothing until an admin publishes it. Text from scanned code is returned as marked, untrusted data, because it may contain prompt injection. So is text that people typed into systems, use cases, artifacts and incidents.

## 14. Threat model

| Threat | Mitigation |
|---|---|
| Malicious repository exploits a scanner | Isolation in section 4, pinned scanner versions and digests, no credentials in the scanner |
| Archive attack (zip bomb, path traversal, symlink) | Limits and path checks before anything is written |
| Scanned code leaves the scanner | No network. An automated test tries HTTP, DNS and the private network |
| One tenant reads another's data | Scoped core services, composite foreign keys, row-level security, a cross-tenant test for every route |
| URL check used to reach internal services (SSRF) | Address blocking, DNS pinning, redirect rechecks. The checker runs without database credentials |
| Webhook URL used for SSRF | Same guarded client |
| A link on a system used to reach internal services through its icon | Same guarded client, `https` only. It fetches only for sites in the starter catalog or already used by the organization, and `PALOUSE_SITE_ICONS=false` turns it off |
| An uploaded or fetched image carries a script | PNG, JPEG, WebP and GIF only for uploads, checked from the bytes, up to 256 KB. Served with its own strict content policy |
| Someone connects a Microsoft tenant that isn't theirs | Signed state tied to the person who started, then a sign-in that proves they administer that tenant |
| A CSV file hides a formula or breaks the list | Formulas are written as text, imports are previewed and all or nothing, and only admins can import |
| A member names themselves an owner to gain access | Only admins and that system's owners change its owners, never with a token, and it's in the activity log |
| Someone approves their own AI tool request | The person who asked is left out of every stage, unless they're the only admin. The timeline and the activity log show who decided |
| A help address is swapped to trick people | Only admins and the system's owners can change it, never with a token, and it's in the activity log |
| A stolen or forgotten agent connection | Read-only unless chosen, tied to one organization, checked on every call, and removed from the account page or by an admin. Unused for 30 days, it has to sign in again |
| An agent pretends to be another one, or tricks someone into connecting it | The page says when an agent chose its own name, and where its access goes. It asks every time, and connecting takes a recent code |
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
- **Hosted:** Fly.io organization `palouse`, region `sjc`. One app machine that stops when idle, one small self-managed Postgres machine, manual backups for now to keep costs down, and scan machines that exist only while scanning. Test at `test.palouse.ai` and production at `app.palouse.ai`, open to anyone with a work email. The first person from a company creates its organization, and later ones ask to join. Self-hosted installs stay by invitation unless `PALOUSE_SIGN_UP=open`. See [docs/operations.md](docs/operations.md).

Scans and background jobs run inside the app machine at first, to save cost. The machine doesn't stop while one is running or due within five minutes.

**Background jobs** run one at a time. One that fails is tried five times, after 1, 4, 16 and 64 minutes, and then shows as failed in the admin portal. What a job changes in the database is saved together with it being done, so a stop halfway never does that work twice. Scheduled work adds one job for each due time, however many servers run, and a server that was off finds it when it starts. On the hosted version, a small Fly machine opens the site every hour, so scheduled work can be up to about an hour late.

## 16. Licensing

- Everything outside `/ee` is AGPL-3.0. `/ee` is source-available under a commercial license, drafted in [ee/LICENSE](ee/LICENSE) and not in force until counsel approves it. Copyright Studio Palouse.
- Outside contributors sign a contributor license agreement. It isn't ready, so no outside pull request is merged until it is. [CONTRIBUTING.md](CONTRIBUTING.md) says so.
- `/ee` in v1: SSO/SCIM, fine-grained RBAC, compliance report export.
- License tiers are checked offline with a signed license file. An expired license turns `/ee` features off and never blocks core or hides data.
- Core is useful alone: registry, scans, policy, approvals, audit log, design systems, building standards, comments, every module in section 2, IT tool connectors, MCP and webhooks.

## 17. Assumptions

Change any of these by commenting on this file.

1. English-only UI in v1. Light and dark themes.
2. Core has three fixed roles. Owning a system and sitting on the AI council give extra access without being roles. Custom roles are `/ee`.
3. Source is never stored after a scan. Findings keep at most a few redacted lines.
4. Scans run on push to the default branch, on pull requests, on demand and nightly for dependency data. Automatic scans leave out the AI review unless an admin turns it on for pushes to the linked branch. What an earlier AI review ruled out stays ruled out when a scan leaves it out.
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
| How should a shared library of reusable code relate to the design system? [#103](https://github.com/StudioPalouse/Palouse/issues/103) | Before Palouse keeps any component code. Until then a design system only describes components in words |
| Does the lifecycle match how companies work, and what can each app builder tell us? The design is approved, and three to five conversations with IT people are still to come. [#104](https://github.com/StudioPalouse/Palouse/issues/104) | Before the timeline is built |
| Can Azure DevOps sign in without a stored key, and how does Palouse hear about a deployment that went ahead while it was down? [#112](https://github.com/StudioPalouse/Palouse/issues/112) | Before pipelines can connect |
| What happens to the names in audit events from before people were kept as ids? They stay for now. [#87](https://github.com/StudioPalouse/Palouse/issues/87) | Before one person's data can be erased |
