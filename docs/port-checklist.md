# Port checklist

Everything in Patch, Studio Palouse's systems catalog, and what happens to it in Palouse. Written from Patch's code at commit `ad0c2d6`. [SPEC.md](../SPEC.md) section 2 describes the result, and [milestones](milestones.md) lists the phases.

Update this in every pull request that ports something: put the pull request's number under Done. If something changes on the way, say so on its line.

Phase 7 compared all of this with Patch's code again. [What's different on purpose](#whats-different-on-purpose) lists what someone who used Patch might look for.

- **Port:** comes over, in the phase shown.
- **Have it:** Palouse has its own version, and that's the one we use.
- **Drop:** doesn't come over, with the reason.

## Features

### Organization, sign-in and frame

| Feature | Decision | Phase | Done |
|---|---|---|---|
| Sign-in, sign-up, password change and reset | Have it | | |
| Work email only, with extra blocked domains from a setting | Have it. The extra setting is dropped: Palouse always requires a work email when sign-up is open | | |
| An admin sends someone a password reset | Drop. "Forgot your password?" does the same without an admin | | |
| Organizations, members, invitations, roles | Have it. Patch's owner and admin become admin | | |
| Leaving an organization yourself | Drop. An admin removes members in Palouse | | |
| Organization in the web address, reserved words, switcher | Have it. New page names are reserved in phase 2 | | #126 |
| Organization address fixed after creation | Have it. In Palouse the address follows the name | | |
| API tokens, read or write | Have it. New routes are added to the scopes | | |
| Activity log | Have it. New records follow Palouse's rules on what it may hold | | |
| Activity feed on Home and on each record | Port, for admins and reviewers only, like the log itself | 2 on | #126 for Home |
| Rate limits, same-origin check, content security policy | Have it | | |
| Email sending | Have it | | |
| Admin center: organizations, suspend, delete, members, admins, log | Have it, as the admin portal | | |
| Admin center: read an organization's catalog | Drop. Palouse staff can't see customers' records | | |
| Dark mode | Have it. It follows the device. The switch to override it is dropped with Patch's page frame | | |
| Sidebar that shrinks to icons, groups that fold | Drop. Part of Patch's page frame | | |
| Groups in the navigation, phone menu | Port, as the grouped sidebar and the More page | 2 | #126, regrouped in #180 |
| Count of requests waiting for you, in the navigation | Port | 5 | #148 |
| Turning features on and off | Port, as modules. Off to start with, where Patch's start on | 2 | #126 for Systems. Each works without the others since #180. Each of the others is offered when its phase ships |
| Home: counts, what needs attention | Port | 2 | #126, and each later phase added its own part. #150 adds artifacts with no owner |
| Home: open problems | Port | 3a | #129 |
| Home: open incidents, waiting for your review | Port | 4 | #147 |
| Search across records, with the keyboard | Port, and add apps, findings and requests | 2 | #126. Each phase adds its records |
| First-run setup: choose, add systems, invite people | Port, joined to Palouse's setup | 2 (modules), 3b | #146 |
| Getting-started checklist, and dismissing it | Port. Patch's step for choosing features is left out, because the checklist only exists once that's done | 3b | #146 |

### Systems

| Feature | Decision | Phase | Done |
|---|---|---|---|
| Systems: list, filter, detail, add, edit, delete | Port onto Palouse's `system`. The fields and permissions come in phase 2, the screens in 3a | 2, 3a | #126 for the fields and permissions, #129 |
| Kind, category, description, link, lifecycle, criticality, platform flag | Port | 2, 3a | #129 |
| Services, listed apart | Port | 3a | #129, #150 for moving one between systems and services |
| Owners: business, technical, admin, champion | Port | 2, 3a | #129 |
| Naming an owner who has no login | Port. Palouse already lets anyone add a person by name while filling in a form | 3a | #129 |
| An owner's access comes from the owners list | Port | 2 | #126 |
| Someone who joins gets what their email address already owns | Have it, and the owners list builds on it | 2 | #126 |
| People: job title, team, access (member, invited, none), what they own | Port | 2, 3a | #129, #150 for the artifacts they own |
| Inviting someone from their person page | Port, with Palouse's invitations | 2 | #126 |
| Teams: description, people, use cases | Port | 2, 4 | #126, #147 |
| Vendors: details, contact, status page, security page, their systems and incidents | Port. The incidents come in phase 4 | 3a, 4 | #129, #147 |
| Matching vendor names, and "did you mean" for typos | Port | 3a | #129 |
| Only admins add vendors, except through an approved AI tool request | Port | 3a, 5 | #129, #148 |
| Renaming a vendor updates its systems, deleting one keeps them | Port | 3a | #129 |
| Starter catalog, filling in details from it, adding many at once | Port | 3a | #129, #150 for services |
| Support route, "Get help", naming the help desk from its link | Port | 3a | #129 |
| Status updates, current status, status page falling back to the vendor's | Port | 3a | #129 |
| Uploaded logos | Port | 3a | #129 |
| Site icons, fetched and kept for 30 days, failures for one | Port, with a copy for each organization | 3a | #129 |
| Guarded client for outside addresses | Port as `packages/safe-fetch`, and add Azure's metadata address | 3a | #129 |
| Export to CSV, blank templates | Port | 3b | #146 |
| Import with preview, all or nothing, for systems, people and vendors | Port | 3b | #146, #150 for owners written as Administrator |
| Import and export of the AI inventory | Port | 5 | #148, #150 for numbers written as 1,200 |
| Microsoft Entra: connect, check for apps, add as systems, disconnect | Port | 3b | #146 |

### Use cases, artifacts and incidents

| Feature | Decision | Phase | Done |
|---|---|---|---|
| Use cases with status, team, systems and artifacts | Port | 4 | #147 |
| Artifacts with type, environment, link, outside id, owner | Port, except the type `app`, which is a Palouse app | 4 | #147 |
| Submissions wait for the system's owner, or an admin if there's none | Port | 4 | #147 |
| Approve, decline with a reason, change and send again | Port. Patch hides a declined one from lists only. Palouse hides it everywhere from everyone but its author | 4 | #147 |
| Security incidents, references, vendor | Port | 4 | #147, #150 for adding one from the vendor's page |
| An incident for a vendor adds that vendor's systems | Port | 4 | #147 |
| Impact on each system and the vendor's response, by its owners | Port | 4 | #147 |

### AI governance

| Feature | Decision | Phase | Done |
|---|---|---|---|
| Council stages: order, any or all, lowest risk, members | Port | 5 | #148 |
| Risk questions and computed tier | Port. Shown as risk level, because apps have risk tiers | 5 | #148 |
| Requests: send, change, withdraw, comment, timeline | Port. Everyone sees all of them, as in Patch, so nobody asks for the same tool twice. The filters for status and "my requests" became a search box and a button for what's waiting for you | 5 | #148 |
| Decisions: approve with conditions, ask for changes, reject | Port | 5 | #148 |
| Nobody reviews their own, and stages with nobody fall back to admins | Port | 5 | #148 |
| Stages already passed stay passed | Port | 5 | #148 |
| Approval adds the tool, its profile and the capability | Port | 5 | #148 |
| AI inventory: profile, review date, conditions | Port | 5 | #148 |
| Capability rulings, usage snapshots, team rollout | Port. Patch doesn't log it when usage is deleted. Palouse does | 5 | #148 |

### Email

| Email | Decision | Phase | Done |
|---|---|---|---|
| Invitation, password reset | Have it | | |
| Verify your address (admin center) | Drop. The admin portal has its own sign-in | | |
| A use case or artifact waits for you, or yours was decided | Port, with a notification. No titles or notes in the email | 4 | #147 |
| An AI tool request waits for you, was commented on, or was decided | Port, with a notification. No titles, comments or conditions in the email | 5 | #148 |

### Agents

| Feature | Decision | Phase | Done |
|---|---|---|---|
| MCP server at `/mcp`, without sessions | Port | 6 | #149 |
| OAuth sign-in, client metadata documents, dynamic registration | Port | 6 | #149 |
| Choosing the organization, consent with write access as a choice | Port, with a new design for how it's tied to an organization, described in section 13 of SPEC.md | 6 | #149 |
| Connected apps, and disconnecting one | Port, called Connected agents | 6 | #149 |
| API tokens work at `/mcp` | Port | 6 | #149 |
| Read-only callers can't write in core | Port, as a read-only database transaction | 6 | #149 |

## Tables

| Patch | Decision | In Palouse | Phase | Done |
|---|---|---|---|---|
| `user`, `session`, `account`, `verification` | Have it | Same names | | |
| `organization`, `member`, `invitation` | Have it | Same names | | |
| `audit_events` | Have it | `audit_event` | | |
| `api_tokens` | Have it | `api_token` | | |
| `platform_admins`, `platform_audit`, `organization_suspensions` | Have it | The `staff` schema, `organization.suspended_at` | | |
| `systems` | Port | `system`, more fields | 2 | #126 |
| `people`, `teams` | Port | `person`, `team`, more fields | 2 | #126 |
| `org_settings` | Port | `organization_settings` | 2 | #126 |
| `system_owners` | Port | `system_owner` | 2 | #126 |
| `vendors` | Port | `vendor` | 3a | #129 |
| `system_updates` | Port | `system_update` | 3a | #129 |
| `system_logos` | Port | `system_logo` | 3a | #129 |
| `site_icons` | Port | `site_icon`, one set for each organization | 3a | #129 |
| `identity_connections` | Port | `identity_connection` | 3b | #146 |
| `use_cases` | Port | `use_case` | 4 | #147 |
| `use_case_systems`, `use_case_artifacts` | Port | `use_case_system`, `use_case_artifact`, with `organization_id` | 4 | #147 |
| `artifacts` | Port | `artifact` | 4 | #147 |
| `security_incidents` | Port | `incident` | 4 | #147 |
| `incident_impacts` | Port | `incident_impact` | 4 | #147 |
| `ai_review_stages`, `ai_review_stage_members` | Port | `ai_council_stage`, `ai_council_member` | 5 | #148 |
| `ai_requests`, `ai_request_steps`, `ai_request_events` | Port | `ai_request`, `ai_request_step`, `ai_request_event` | 5 | #148 |
| `ai_profiles` | Port | `ai_profile` | 5 | #148 |
| `ai_capabilities` | Port | `ai_capability` | 5 | #148 |
| `ai_usage_snapshots` | Port | `ai_usage` | 5 | #148 |
| `ai_team_rollouts` | Port | `ai_rollout` | 5 | #148 |
| `jwks`, `oauth_client`, `oauth_resource`, `oauth_client_resource`, `oauth_refresh_token`, `oauth_access_token`, `oauth_consent`, `oauth_client_assertion` | Port | Same names, plus `agent_connection` | 6 | #149 |

## API routes

Under `/api/v1` in both. Patch's paths and tokens stop working. Palouse uses `PATCH` where Patch uses `PUT` to change a record. "Same" means the same path and purpose: names of fields and what comes back can differ.

| Patch | Decision | In Palouse | Phase | Done |
|---|---|---|---|---|
| `GET /me` | Have it. It isn't open to tokens | Gains modules, and whether you're on the council | 2, 5 | #126, #148 |
| `GET /activity` | Have it. It isn't open to tokens | `GET /audit` | | |
| `GET /tokens`, `POST /tokens`, `DELETE /tokens/:id` | Have it | Same | | |
| `POST /members/:userId/password-reset` | Drop | See Features | | |
| `GET /settings/features`, `PUT /settings/features` | Port | `GET /me`, `PATCH /organization` | 2 | #126 |
| `GET /search` | Port | Same | 2 | #126 |
| `GET /people`, `POST /people` | Have it | Same, with the new fields, without filters | 2 | #126 |
| `GET /people/:id`, `PUT /people/:id`, `DELETE /people/:id` | Port | Same | 2 | #126 |
| `GET /teams`, `POST /teams` | Have it | Same, with the new fields, without filters | 2 | #126 |
| `GET /teams/:id`, `PUT /teams/:id`, `DELETE /teams/:id` | Port | Same | 2 | #126 |
| `GET /systems` | Have it | Same, with the new fields, without filters | 2, 3a | #129 |
| `POST /systems`, `POST /systems/bulk` | Port | Same | 3a | #129 |
| `GET /systems/:id`, `DELETE /systems/:id` | Port | Same | 3a | #129 |
| `PUT /systems/:id`, `PUT /systems/:id/support` | Port | `PATCH /systems/:id`, which also renames and combines | 2, 3a | #129 |
| `POST /systems/:id/owners`, `DELETE /systems/:id/owners/:ownershipId` | Port | Same | 3a | #129 |
| `GET /systems/:id/updates`, `POST /systems/:id/updates`, `DELETE /systems/:id/updates/:updateId` | Port | Same | 3a | #129 |
| `GET /systems/:id/logo`, `PUT /systems/:id/logo`, `DELETE /systems/:id/logo` | Port | Same | 3a | #129 |
| `GET /icons` | Port | Same | 3a | #129 |
| `GET /catalog` | Port | `GET /starter-catalog` | 3a | #129 |
| `GET /vendors`, `POST /vendors`, `GET /vendors/:id`, `PUT /vendors/:id`, `DELETE /vendors/:id` | Port | Same | 3a | #129 |
| `GET /export/:file` | Port | `GET /export/:dataset` | 3b, 5 | #146, #148 |
| `POST /import/:dataset` | Port | Same | 3b, 5 | #146, #148 |
| `GET /integrations`, `POST /integrations/entra/connect`, `GET /integrations/:provider/apps`, `DELETE /integrations/:provider` | Port | Same, for `entra` | 3b | #146 |
| `GET /api/integrations/entra/callback` | Port | `GET /integrations/entra/callback` | 3b | #146 |
| `GET /getting-started`, `POST /getting-started/dismiss` | Port | Same | 3b | #146 |
| `GET /review` | Port | `GET /submissions` | 4 | #147 |
| `GET /use-cases`, `POST /use-cases`, `GET /use-cases/:id`, `PUT /use-cases/:id`, `DELETE /use-cases/:id`, `POST /use-cases/:id/review` | Port | Same, with `PATCH` in place of `PUT` | 4 | #147 |
| `GET /artifacts`, `POST /artifacts`, `GET /artifacts/:id`, `PUT /artifacts/:id`, `DELETE /artifacts/:id`, `POST /artifacts/:id/review` | Port | Same, with `PATCH` in place of `PUT` | 4 | #147 |
| `GET /incidents`, `POST /incidents`, `GET /incidents/:id`, `PUT /incidents/:id`, `DELETE /incidents/:id` | Port | Same, with `PATCH` in place of `PUT` | 4 | #147 |
| `PUT /incidents/:id/impacts/:systemId`, `DELETE /incidents/:id/impacts/:systemId` | Port | Same | 4 | #147 |
| `GET /ai/council`, `POST /ai/council/stages`, `PUT /ai/council/order`, `PUT /ai/council/stages/:id`, `DELETE /ai/council/stages/:id` | Port | Same | 5 | #148 |
| `GET /ai/requests`, `POST /ai/requests`, `GET /ai/requests/:id`, `PUT /ai/requests/:id` | Port | Same | 5 | #148 |
| `POST /ai/requests/:id/decision`, `POST /ai/requests/:id/comments`, `POST /ai/requests/:id/withdraw` | Port | Same | 5 | #148 |
| `GET /ai/inventory` | Port | `GET /ai/tools` | 5 | #148 |
| `GET /systems/:id/ai`, `PUT /systems/:id/ai`, `DELETE /systems/:id/ai` | Port | Same | 5 | #148 |
| `POST /systems/:id/ai/capabilities`, `PUT /systems/:id/ai/capabilities/:capabilityId`, `DELETE /systems/:id/ai/capabilities/:capabilityId` | Port | Same | 5 | #148 |
| `POST /systems/:id/ai/usage`, `DELETE /systems/:id/ai/usage/:snapshotId` | Port | Same | 5 | #148 |
| `PUT /systems/:id/ai/rollouts/:teamId` | Port | Same | 5 | #148 |
| `GET /connected-apps`, `DELETE /connected-apps/:id` | Port | `/connected-agents` | 6 | #149 |
| `/mcp`, `/.well-known/*` for OAuth | Port | Same | 6 | #149 |
| `/healthz`, `/api/config`, `/api/auth/*` | Have it | Palouse's own | | |
| `/api/admin/*` (16 routes) | Have it | The admin portal's own routes | | |

## Pages

| Patch | Decision | In Palouse | Phase | Done |
|---|---|---|---|---|
| `/sign-in`, `/sign-up`, `/onboarding`, `/forgot-password`, `/reset-password`, `/accept-invitation/$id` | Have it | Palouse's own | | |
| `/admin` and the pages under it | Have it | The admin portal | | |
| `/activity` | Have it | Same | | |
| `/settings`, `/settings/$section` | Have it | User settings, Settings and People, with new sections | 2 on | #126 for Modules |
| `/` | Port | Home | 2 | #126 for what exists so far |
| `/people`, `/people/new`, `/people/$id`, `/people/$id/edit` | Port | Same | 2 | #126 |
| `/teams`, `/teams/new`, `/teams/$id`, `/teams/$id/edit` | Port | Same | 2 | #126 |
| `/systems`, `/systems/new`, `/systems/$id`, `/systems/$id/edit` | Port | Same | 3a | #129 |
| `/services`, `/services/new`, `/services/$id`, `/services/$id/edit` | Port | Same | 3a | #129 |
| `/vendors`, `/vendors/new`, `/vendors/$id`, `/vendors/$id/edit` | Port | Same | 3a | #129 |
| `/catalog` | Port | Part of adding systems | 3a | #129 |
| `/setup` | Port | `/welcome` | 3b | #146 |
| `/import-export` | Port | `/import`. Patch's old address isn't kept | 3b | #146 |
| `/use-cases`, `/use-cases/new`, `/use-cases/$id`, `/use-cases/$id/edit` | Port | Same | 4 | #147 |
| `/artifacts`, `/artifacts/new`, `/artifacts/$id`, `/artifacts/$id/edit` | Port | Same | 4 | #147 |
| `/incidents`, `/incidents/new`, `/incidents/$id`, `/incidents/$id/edit` | Port | Same | 4 | #147 |
| `/ai` | Port | `/ai-tools` | 5 | #148 |
| `/ai/requests`, `/ai/requests/new`, `/ai/requests/$id`, `/ai/requests/$id/edit` | Port | `/requests`, shared with requests for apps | 5 | #148 |
| `/oauth/organization`, `/oauth/consent` | Port | `/oauth/consent`, where the organization is one of the choices. `/oauth/problem` when an agent can't be connected | 6 | #149 |

## MCP tools

| Tool | Decision | Phase | Done |
|---|---|---|---|
| `search` | Port | 6 | #149 |
| `list_systems` | Port | 6 | #149 |
| `get_system` | Port | 6 | #149 |
| `find_owner` | Port | 6 | #149, #150 for finding a person by email address |
| `get_vendor` | Port | 6 | #149 |
| `list_incidents` | Port | 6 | #149 |
| `list_use_cases` | Port | 6 | #149 |
| `find_artifacts` | Port | 6 | #149, #150 for ids from where it was built |
| `list_ai_tools` | Port | 6 | #149 |
| `request_ai_tool` (needs write access) | Port | 6 | #149 |

## Settings for whoever runs it

| Patch | Decision | In Palouse | Phase | Done |
|---|---|---|---|---|
| `DATABASE_URL`, `DATABASE_POOL_SIZE`, `PORT`, `NODE_ENV`, `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `MAIL_FROM` | Have it | Palouse's own settings | | |
| `PATCH_BASE_URL`, `PATCH_CLIENT_IP_HEADER` | Have it | `PALOUSE_BASE_URL`, `PALOUSE_CLIENT_IP_HEADER` | | |
| `PATCH_ALLOW_SIGNUP`, `PATCH_REQUIRE_WORK_EMAIL` | Have it | `PALOUSE_SIGN_UP` | | |
| `PATCH_BLOCKED_EMAIL_DOMAINS` | Drop | See Features | | |
| `PATCH_AUTO_MIGRATE` | Drop | Palouse updates the database with a separate login, never from the server | | |
| `PATCH_PLATFORM_ADMINS`, `PATCH_ADMIN_HOST` | Have it | The admin portal's own settings | | |
| `PATCH_SITE_ICONS` | Port | `PALOUSE_SITE_ICONS` | 3a | #129 |
| `PATCH_ENTRA_CLIENT_ID`, `PATCH_ENTRA_CLIENT_SECRET` | Port | `PALOUSE_ENTRA_CLIENT_ID`, `PALOUSE_ENTRA_CLIENT_SECRET` | 3b | #146 |

## Tests

Rewritten for Palouse's helpers in the phase that ports what they cover.

| Patch test | Decision | Phase | Done |
|---|---|---|---|
| `core.test.ts` | Port. Tenant isolation goes in `isolation.test.ts` | 2, 3a, 4 | #126 for search, people and combining, #129 for systems, #147 for the rest |
| `features.test.ts` | Port | 2 on | #126 for Systems, in `modules.test.ts` |
| `people.test.ts` | Port | 2 | #126 |
| `roles.test.ts` | Port | 2, 4 | #126 for owners and admins, #147 for reviews |
| `catalog.test.ts` | Port | 3a, 3b | #129, #146 |
| `services.test.ts` | Port | 3a, 4 | #129, #147 |
| `support.test.ts` | Port | 3a | #129 |
| `site-icons.test.ts` | Port | 3a | #129 |
| `csv.test.ts` | Port | 3b, 5 | #146, #148 |
| `identity.test.ts` | Port | 3b | #146 |
| `security.test.ts` | Port the Entra part. Palouse tests the rest | 3b | #146, #150 for the page's security policy, resets that end sessions, and tokens |
| `ai.test.ts` | Port | 5 | #148 |
| `mcp.test.ts`, `mcp-oauth.test.ts` | Port | 6 | #149, #150 |
| `token-scopes.test.ts` | Port the read-only part. Palouse tests the rest | 6 | #149 |
| `api.test.ts`, `mail.test.ts`, `members.test.ts`, `org-urls.test.ts`, `platform.test.ts`, `rate-limit.test.ts`, `work-email.test.ts` | Have it | | |

## What's different on purpose

Found in phase 7, and left as it is. Nothing here loses a record or opens one to more people than Patch did, except where it says so.

**API**

- Lists come back whole. Patch could filter them with `q`, `kind`, `status` and so on. Palouse ignores those, so a script does its own filtering. The MCP tools do have filters.
- Names can be 120 characters, use case and incident titles 200, and descriptions of systems and teams 2,000. Patch allowed 200, 300 and 5,000.
- The list of AI requests stops at the newest 500.
- Search needs two characters.

**People and access**

- Anyone in the organization can add a person with a name and an email address, as Palouse already allowed for app owners. Patch kept that for admins and owners of systems. Job title and team are still up to admins.
- Only admins see who's been invited. To everyone else, that person can't sign in.
- The email address of someone who can sign in can't be changed by an admin, because it's how they sign in.
- Admins can see and end everyone's connected agents and API tokens. In Patch, people only had their own.
- An owner can't take their last system off an approved use case. An admin can.
- An agent that asks for write access only can't be connected without it.

**Notifications**

- People aren't told about something they did themselves. Someone in two council stages in a row finds the second one under Waiting for you.

**Screens**

- Lists of vendors, teams and systems leave out some counts, such as open incidents or use cases. Each record's own page lists them.
- A system's page says how an incident affects it. What the vendor said is on the incident's page.
- Lists of use cases and artifacts have one search box, which also finds a stage, in place of a filter for each.
- The activity log names each record and doesn't link to it.
- Tools due for another look show their date once it has passed.

**MCP**

- Long texts are cut to 300 characters in a list, and whole when only one record fits.
- Lists inside one record stop at 50 and say how many there are.
