# Palouse threat model

Use this file to review changes to Palouse itself. The optional AI review inside Palouse processes customer repositories. GitHub checks pull requests to Palouse. Any AI feedback on those changes is advisory. These have separate data flows and permissions.

This model describes the protections changes must preserve. Check the implementation and tests for the affected path. [SPEC.md](SPEC.md) sections 2, 4, 7 and 14 define the intended behavior. [Milestones](docs/milestones.md) track delivery. [Customer policies](apps/web/src/pages/policies.tsx) describe the hosted service.

## What needs protection

- **Customer data** includes private source, excerpts, findings, app and system inventories, people, requests and even the existence of records in search results.
- **Authority** comes from sessions, invitations, API tokens, GitHub installations, connected Microsoft tenants, staff access and deployment credentials. A customer admin controls one organization. Staff use a separate support portal.
- **Decisions and evidence** depend on the right repository revision, accurate scan coverage, current permissions and a verifiable activity history.
- **Availability** depends on bounded downloads, parsing, background work, scanner resources and paid model calls.

Assume an unauthenticated caller, a member with limited rights, a former owner or a holder of a stolen token can choose request parameters directly. A repository author controls files and text even in a private repository. Treat scanner output, model responses and third-party data as untrusted.

## Where trust changes

### Browser or script to the API

[HTTP handling](apps/server/src/http.ts) and [API entry points](apps/server/src/app.ts) enforce request limits, browser origin checks for changes, authentication and two-step sign-in. Preserve recent confirmation for sensitive operations. Bind invitations, account recovery and organization selection to the verified person. Check suspension, deletion and revocation on subsequent access.

A bearer token replaces the cookie. Its authority is the intersection of its one organization, [allowed routes](apps/server/src/token-routes.ts) and the holder's current rights. Keep issuance read-only by default, store only the token hash and enforce expiry. Even an admin's write token cannot lower risk, approve, waive, publish, manage people or create tokens.

### Agents over MCP

- [The connection](packages/core/src/agent-connections.ts) decides what an agent reaches, and the token only names it. Look it up on every call, matched to the token's person, client and organization, along with membership, role, two-step sign-in, modules and whether the organization is open. Refuse fresh tokens on the same check.
- `/mcp` takes a bearer token and never the cookie, and refuses other websites. An agent's token is no use on the rest of the API. An API token works at `/mcp` with what it already may do.
- Reading is a [read-only transaction](packages/core/src/context.ts), for connections and for read tokens. Hiding a tool isn't the protection.
- [The list of tools](apps/server/src/mcp-tools.ts) is fixed by a test. None may approve, decide, waive or change settings. Each calls core as the person, so it can't see more than they can.
- Everything an agent says about itself is a claim. [Only its website](apps/server/src/agent-auth.ts) is checked, when its id is an address there. Read that page with the guarded client, and drop the fields of a registration that would have the sign-in library call an address by itself.
- Connecting asks every time and needs a recent code. Open only the sign-in library's addresses that agents need, and keep its own consent address closed.
- Answers carry text that people typed, so they say so, and keys are taken out. That lowers the risk of a planted instruction and doesn't remove it, which is why no tool can decide anything.
- Support can end someone's agents by signing them out, without seeing them: the entry in the activity log triggers it.

### API and workers to PostgreSQL

Build [context](packages/core/src/context.ts) from checked membership. Enforce access in core. Scope transactions and joins by organization, with [database scope](packages/db/src/index.ts), forced row-level security, tenant-aware references and restricted grants as additional safeguards. Keep pre-membership lookups and worker queue access narrowly scoped. Re-enter the correct tenant for job data.

- Members see findings only for apps they added or own, and only their own app requests. Admins and reviewers have broader access within the organization. Apply those rules to search, counts, links, notifications and exports. Token search must omit app requests.
- Gate module-specific data even on direct requests. Disabling a module preserves its records. Preserve the base app-to-system links. Ownership applies only to the named system and ends on removal.
- Keep `palouse_app` separate from migration credentials. The [staff portal](apps/server/src/admin.ts) uses separate accounts, two-step sign-in and `palouse_staff`. Check [column grants](packages/db/drizzle/0014_staff.sql) and later migrations. Staff may see operational status and limited failure details. Keep findings, code, app and repo names out of the portal.

### Systems, owners and pictures

- Ownership is checked again on every change, inside the transaction that makes it. An owner can name other owners and post updates that everyone reads, for that system only. Adding and deleting systems and managing vendors stay with admins. An admin who names a new vendor on a system adds it, and an owner can't.
- Everyone sees when a system renews. Its cost, seats and contract link are only for admins, reviewers and that system's owners, and end with the role or the ownership. [One place](packages/core/src/systems.ts) reads systems for pages, lists, exports, the API and MCP, and leaves them out. Don't add them to search or to the Overview, which everyone reads. The contract link can be enough to open the file, so keep it out of the activity log and MCP answers.
- Services are out of sight while their module is off, on lists, counts, search, people's pages and direct requests.
- [Icons](packages/core/src/logos.ts) make the server open a website that a person named. Every such request goes through the [guarded client](packages/safe-fetch/src/index.ts): https on port 443, public addresses only, checked as each connection is made and again on each redirect, with limits on size and time. Icons come only from the starter catalog and from websites that the organization's systems and vendors already link to. Each organization has its own copy, so none can tell what another looked up.
- Judge an image by its first bytes and never by what a browser or server calls it. Serve it with its own type, `nosniff` and a policy that lets it load, run and reach nothing. Uploads can't be SVG.
- Image addresses name the organization in the query, because a page can't send a header with one. Only image routes read it, and membership is checked as it is for the header.

### Checks of live addresses

- The [check](packages/url-check/src/index.ts) opens an address that a person typed and reads whatever comes back, so both the address and the answer are hostile. Every request goes through the [guarded client](packages/safe-fetch/src/index.ts), which also allows port 80 here. It stays on the registered host, with or without `www`, and scripts have to come from the page's own origin.
- Someone has to confirm that the address may be checked, and changing it asks again. That's checked when a check is asked for, again when it starts, again before results are saved, and before each weekly one.
- It runs in [a process of its own](apps/server/src/check-process.ts) with an empty environment, no file access beyond its own code, and limits on time, memory and output. The server [validates the answer](packages/sarif/src/index.ts). Its network isn't cut off, because it needs one. On the hosted version it shares the server's machine, so the guarded client is what keeps it out of the private network.
- Never send anything but GET and HEAD, follow a link, guess a path, or use a key it finds. Limits per app, organization and website keep Palouse from being used to flood one. The route is closed to tokens.
- Say the same thing for a name that doesn't exist and one that leads to a private address, so nobody learns which names exist inside.
- It sees one page from outside. It never counts as a scan of the code or changes an app's status.

### Submissions and incidents

- Anyone can send in a use case or an artifact, so treat what they hold as untrusted text that everyone reads. An owner of the system or an admin decides, and that's checked in the transaction that saves the decision. The decision names the version that was read, so nobody approves something that changed since.
- A declined one is only for its author. [One place](packages/core/src/submission-access.ts) says who sees what, and lists, counts, links, search, notifications, emails and the activity log all go through it. An admin gets the same answer as for one that doesn't exist.
- A token never approves, and what an owner or an admin sends in with one waits for review. Nor can it register an artifact as an app.
- Each person can have 50 waiting, and there's an hourly limit on adding and changing them, because each one emails its reviewers. The email is checked again as it goes out, so nobody hears about something they can't open anymore.
- Only admins add, change or delete incidents. A system's owner can record what one means for that system and no other.

### AI tool requests and the council

- Everyone in the organization reads every request, comment and decision, and a read token can too. Treat all of it as untrusted text. Requests for apps stay members-see-own, including on the shared page.
- [Who can decide](packages/core/src/ai-requests.ts) is worked out from the council as it is now, inside the transaction that saves the decision, and never from what the page showed. The person who asked is left out unless they're the only admin. An admin has no say in a stage that has its own people. Only when a stage has nobody else do admins decide.
- A decision names the version that was read. Two people deciding at once take turns, and the second finds out. The history of a request can only be added to, in the database as well.
- The last approval adds a system, and a vendor if it's new, for someone who may not be an admin. That path is only for an approval, and only for the names in the request. It never lowers a risk level that's there.
- Only admins change the council, with a recent code and never with a token. A seat in a stage needs two-step sign-in while the module is on. A person can read their own seats before an organization is chosen, because that's when it's decided if they need it.
- A token can read all of this, send in a request and record usage. It can't decide, comment, withdraw or change the council or what a tool may be used for.
- Each person can have 50 open requests, and there's an hourly limit on what sends email. Emails and the activity log hold ids and fixed values, never what people typed.

### Files in and out

- [Imports](packages/core/src/import.ts) are for admins and closed to API tokens. They go through the same steps as the forms, so the same checks and activity log apply. A file is applied in one transaction or not at all. Bound its size, its rows and how many are read at once.
- [Exports](packages/core/src/export.ts) read the same lists as the pages, for the same person, so a file never holds more than they could open. Services stay out while their module is off. Cells that a spreadsheet would run as a formula are written as text.

### Microsoft Entra

- The tenant id that comes back from Microsoft's consent page is part of an address that anyone can edit. [Connecting](apps/server/src/entra-state.ts) needs a second step: the admin signs in to that tenant, and Microsoft's answer has to name the same tenant, our app, this attempt and an administrator role. Each step's state is signed for its own purpose and tied to the person who started it. Role, membership and module are checked again at the end.
- Palouse's one client secret can read the app list of every connected tenant. Which tenant an organization may ask about is decided only by its own saved row.
- [The client](packages/ingest/src/entra.ts) talks only to Microsoft's addresses, follows no redirects, and refuses a next page anywhere else, because the token goes with it. App names and links come from outside: take out hidden characters, bound them and keep only https links.
- Results on the address are fixed words. Never show Microsoft's own error text.

### GitHub to the worker and scanner

Bind [GitHub state](apps/server/src/github-state.ts) to the initiating user and verify installation ownership. Use short-lived, read-only access to selected repositories. Recheck access when work runs. Only [the job that shows a result on a commit](packages/core/src/github-checks.ts) gets a token that can write, and that one can write checks and can't read code. Anyone can read a check in a public repo, so findings are only named in private ones, going by what GitHub says at that moment. A failed, partial or unfinished scan never gives a passing check. Keep credentials out of archives, redirects to other hosts, scanner processes and logs.

Anyone can call [the address that GitHub sends messages to](apps/server/src/github-hook.ts). Check the signature over the raw body, in constant time, before reading any of it, and bound its size. A message names an installation and never an organization, and several organizations can have connected the same one. The [database policy](packages/db/drizzle/0025_github_webhooks.sql) for finding them only allows reading connections with that id. Everything after that runs inside one organization. Take only ids from the message and [ask GitHub](packages/core/src/github-news.ts) for the rest, so an old, repeated or out-of-order message can't save something wrong. Do each delivery once. A repo that was public and is private now has to be linked again, and its new name isn't shown. A push only says which linked apps to scan, and the [scan](packages/core/src/auto-scans.ts) asks GitHub for the newest commit. Anyone can open a pull request in a public repo, so its code is read through that repo and never through the fork, with the same read-only access, no AI review and limits of its own. What it finds is [stored apart](packages/core/src/scans.ts) and never changes the app's findings, status or packages. Automatic scans have limits and a place in the queue of their own, so a busy repo can't keep people waiting, and they only use the AI review for pushes an admin included.

People and scripts can also [upload a zip](apps/server/src/uploads.ts). Check that they may scan the app before reading any of it. Write it straight to a private folder the scanner can't see, with limits on its size and on how many can wait, and delete it once it's scanned, whatever happened. Never open it in the server. [Unpacking](scanner/src/unzip.ts) happens inside the scanner's isolation. A zip that holds something it can't read, or a name that points outside, fails the scan, so that nothing is passed over in silence. Settings files with values in them are named and not opened.

The [worker](apps/server/src/worker.ts) streams the archive. Bound input and expanded sizes, file counts, time and concurrency. [Extraction](scanner/src/extract.ts) must confine ordinary files to the work area. Never install, build, resolve or execute customer code.

| Deployment | Required containment |
| --- | --- |
| [Self-hosted](docker-compose.yml) | Networkless, unprivileged scanner with resource limits, read-only root and no Docker socket. Use a fresh job ID, validate the shared result file and clean up on failure too. |
| [Hosted](apps/server/src/scan-fly.ts) | One disposable machine per scan, authenticated handoff, verified egress policy and [process isolation](docs/scanner-isolation.md). Refuse work if either layer fails. Destroy machines and sweep abandoned jobs. |

Keep networked vulnerability database refresh separate from customer source. Treat scanner releases, rules, dependencies and CI actions as trusted code changes. That includes the parser our [own checks](scanner/src/checks) use on customer code. They read it as text in a process of their own, with a limit on time and memory. Review their sources, pins, permissions and access to credentials.

### Scanner to worker, storage and optional AI

1. [Scanner tools](scanner/src/job.ts) must remove detected secrets across results before truncation or export. In `.env` files, hide every value, because most passwords there match no pattern. Validate size, schema and paths in [SARIF processing](packages/sarif). Render excerpts and imported text as bounded text. Never retain full source after the job.
2. Send source and findings to Anthropic only with admin opt-in and a configured reviewer. Withhold review source if Gitleaks fails. Strip known secrets and setting values inside the scanner. Undetected secrets can still reach the provider.
3. Give the model no tools or approval authority. [Review validation](packages/review) checks cited locations and evidence. Preserve scanner severity. AI cannot dismiss leaked secrets or vulnerable packages. Keep ruled-out findings traceable.
4. Bind results to the right app, revision and live job lease. Preserve valid findings on failure. Missing coverage, a failed tool or a failed requested review cannot establish a pass. Never infer a fix from an unread file or a stale worker result.

### A customer's own scanner to findings

- [The route](apps/server/src/results.ts) takes a file from a pipeline. Only a token made for one app opens it, and that token opens nothing else. A token that writes can't, or an agent could vouch for its own code.
- Treat the file as hostile. [The reader](packages/sarif/src/outside.ts) limits its size before and after unpacking, reads one at a time, never keeps code from it, removes known secrets before cutting text, and keeps paths inside the repo and links to https.
- A result that is missing, failed or cut short can't resolve a finding or satisfy a release rule. Nor can one about another repo, branch or folder. One tool can't resolve what another found.
- Whoever holds the token can send a clean file for code that nobody scanned. Palouse can't detect that. It records who sent what for which commit. Our own scan still runs, and its findings aren't touched.

### Findings to the release rules

The [release rules](packages/policy) decide whether an app is blocked, so changing a finding or a risk tier is a way around them. A failed, partial or missing scan is never a pass. What the AI review rules out keeps blocking until a reviewer or an admin [agrees](packages/core/src/scans.ts), and API tokens can't answer, or an agent could clear the way for its own code. Rules are read as YAML with a size and depth limit, without aliases or tags, and an unknown check is refused. Keep published rules and past results insert-only. [Publishing](packages/core/src/release-rules.ts) needs an admin with a recent sign-in, is closed to tokens, and is refused if someone else published since the edit began. A preview runs read-only.

### Asking for a release to approving it

- A person asks and [another person decides](packages/core/src/approvals.ts). Every route is closed to API tokens and there's no MCP tool, or an agent could approve its own code. Whoever asked can't decide unless an admin allowed it, and the activity log marks each time.
- An approval names exactly one commit or upload, and the app's risk tier. Anything newer isn't covered, and the release rules still run each time, so it can't get past a block. Don't store "out of date" as a state that something has to remember to set.
- An app with no code can be approved for [its address and systems](packages/core/src/app-details.ts). That must not become a way around a scan: it only applies when there's no linked repo and no scan of uploaded code, whatever that scan's result, and the pages say that nobody looked at the code.
- Decisions hold a lock on the request, so two reviewers can't leave a mixed result, and each one counts once. What they said is insert-only.
- Approving a business-critical release needs a sign-in from the last 15 minutes. The API checks it for every role, and again that the tier didn't change on the way.
- Notes are untrusted text. Show them as text, and keep them out of the activity log.
- Accepting a finding, or agreeing that it's not a problem, takes the same care: [another person decides](packages/core/src/waivers.ts), no tokens or MCP tools, a recent sign-in when it's business-critical. Accepting one has to have an end, which the database enforces. [One place](packages/core/src/standing.ts) says whether an answer still stands. Use it wherever open findings are counted or listed, or a page and the release rules could disagree.
- Approving an app for a system that needs it follows the same rules, in [one place](packages/core/src/system-approvals.ts). Whether a yes is missing is [worked out on read](packages/core/src/system-needs.ts), so a request that was never made still counts as missing. A member or token can't take such a system off an app while the code still has it. Combining two systems never creates a yes that nobody gave, and removing a system and adding it again doesn't bring one back.

### Stored records to people and services

Commit governed writes and [audit events](packages/core/src/audit.ts) together. Preserve per-organization ordering, insert-only access and verification of historical entries. Attribute support and token actions. Record people by ID and omit sensitive free text. Check errors, telemetry, exports, email and backups as separate disclosure paths. Keep findings and code out of email. Preserve deletion, retention and backup disclosures.

## As features ship

Apply these requirements when the relevant paths are introduced. See [the port checklist](docs/port-checklist.md) for status.

- Guard webhooks against internal destinations through DNS resolution and redirects, with the guarded client that icons and URL checks use.
- Verify external account ownership and webhook authenticity and freshness. Ticket changes must never resolve a finding or approve a release.
- Keep agent tools within user scope. Reserve approvals, waivers and policy publication for people. Enforce reviewer eligibility, conflicts and commit binding for decisions.

Runtime monitoring of customer apps, penetration testing, discovery of unregistered apps and compromise of the host or database superuser fall outside the v1 guarantees. Review changes to deployment privileges and backup access even within those limits.
