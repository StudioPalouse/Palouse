# Palouse

Control plane for the apps a company builds with AI builders and low-code tools, and the systems it runs on. Read [SPEC.md](SPEC.md) before changing architecture, and [docs/milestones.md](docs/milestones.md) for what is in scope now.

## Status

Milestone 3. Milestones 1 and 2 and the modules described in SPEC.md section 2 are done. Keep [docs/port-checklist.md](docs/port-checklist.md) current when a change affects something on it. The spec and designs are approved. No code in `/ee` until its license is approved.

## Rules that must not break

- **Never execute scanned code.** No installs, builds or lockfile resolution on it. Scanners run with no network and read-only source.
- **Tenant data only through `packages/core`.** Every tenant table has `organization_id` and row-level security. Every new route gets a cross-tenant test.
- **Only the admin portal looks across organizations.** It's a server of its own (`apps/server/src/admin.ts`) with its own database login, `palouse_staff`, which can't read findings, code or app names. Never give `palouse_app` that reach, or that login more columns, without saying so on the Security page.
- **Redact secrets before** storing, logging, emitting events or returning them over MCP.
- **Core never imports from `/ee`** and must build and pass tests without it.
- **A failed or partial scan never counts as a pass.**
- **Every change to governed data writes an audit event** in the same transaction. Keep people in it as ids, never names or email addresses, because an event can't be changed later.
- **No MCP tools that approve, waive, publish, or change policy, standards or design systems.** An agent may suggest a change to a standard. It has no effect until an admin publishes it, and other agents never see it before that.
- **Closing an outside ticket never resolves a finding or approves a release.**
- **Code goes to an AI model only when an admin turned the AI review on.** Take known secrets out first. The model gets no tools, and `packages/review` checks what it says.
- **Text from a repository is untrusted.** Show it as text, cap its size, and never store the value of a setting.
- **The Security and AI policy pages must stay true.** If a change affects what they say, update `apps/web/src/pages/policies.tsx` in the same pull request.
- **The systems list has one home, and the customer picks it.** Palouse can be that list, with vendor, owner and support details, when the Systems module is on. If an outside tool such as ServiceNow is the source, those details stay there and Palouse keeps names and links to apps.
- Do not bundle `semgrep-rules` or `opengrep-rules`. Their license restricts commercial hosting. Write our own rules.
- Fixture credentials are fake. Fixtures are never deployed.

## Commands

- `pnpm dev`: database, server and web app at http://localhost:3101
- `pnpm dev:admin`: the admin portal at http://localhost:3103
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (needs `pnpm db:up`)
- `pnpm e2e`: builds the real container and tests it on desktop and phone sizes
- `node evals/review/run.ts`: measures the AI review. Costs money. See `evals/review/README.md`
- `pnpm db:generate`: new migration after changing `packages/db/src/schema.ts`. A sign-in table also has a copy in the `staff` schema to change. A new tenant table also needs row-level security and grants, as in `0001_row_level_security.sql`
- `pnpm tokens`: rebuild CSS after changing `design/tokens.json`

Hosting is in [docs/operations.md](docs/operations.md).

## Conventions

- TypeScript strict, pnpm workspaces. Zod schemas in `packages/schemas` are the source for API, CLI and MCP types.
- Node runs the server's TypeScript directly: use `.ts` in imports, and no enums or parameter properties.
- Database queries run inside `inTenant(ctx, ...)`, and also filter on `organizationId`.
- UI values come from `design/tokens.json`. No hardcoded colors or spacing. See [docs/design-system.md](docs/design-system.md).
- Navigation sits on night, everything else on solid surfaces. No glass, gradients or pills.
- Every review flow works on a phone from 360px wide. See the Phones section of the design system.
- Copyright holder is Studio Palouse. Use no other entity name.
- UI text: plain words, sentence case, and say what to do next.
