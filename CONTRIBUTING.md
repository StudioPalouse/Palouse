# Contributing to Palouse

Thanks for helping. This page covers the agreement you sign first, how to set up, and the rules a pull request must not break.

## Contributor License Agreement

Palouse is open core. Everything outside `/ee` is AGPL-3.0, and `/ee` is under a separate commercial license. To ship your work in both, and to keep the option of changing the open source license later, every outside contribution is covered by the [Contributor License Agreement](CLA.md). You keep the copyright to your work and give Studio Palouse a license to distribute it.

When you open your first pull request, a check asks you to sign by posting a comment. The pull request can't be merged until you have. One signature covers all your contributions.

If you contribute as part of your job, check with your employer first. They may need to sign an entity agreement.

## Before you start

- Read [SPEC.md](SPEC.md) before changing how things fit together, and [the milestones](docs/milestones.md) for what's in scope now.
- For anything bigger than a small fix, comment on the issue or open one first, so we can agree on the approach before you write it.
- Found a security problem? Don't open an issue. Follow [SECURITY.md](SECURITY.md).

## Set up

You need Node 24 or later, pnpm and Docker.

```bash
pnpm install
cp .env.example .env   # settings for development
pnpm dev         # database, server and web app at http://localhost:3101
```

## Checks to run

Run these before you open a pull request. CI runs them too.

```bash
pnpm lint
pnpm typecheck
pnpm test        # needs the database: pnpm db:up
pnpm --filter @palouse/web exec playwright install chromium   # once, for the next line
pnpm e2e         # builds the container and tests it at desktop and phone sizes
```

If you change the scanner or the rules, also run the fixture check. The first run downloads the vulnerability data:

```bash
docker build -f scanner/Dockerfile -t palouse-scanner .
docker volume create palouse-scan-dev
docker run --rm -v palouse-scan-dev:/data palouse-scanner node /scanner/refresh.ts
scripts/check-fixtures.sh
```

If you change `packages/db/src/schema.ts`, run `pnpm db:generate` and commit the migration. If you change `design/tokens.json`, run `pnpm tokens`.

## Rules a pull request must not break

[CLAUDE.md](CLAUDE.md) has the full list. The ones that come up most:

- Never run scanned code. No installs, builds or lockfile resolution on it.
- Tenant data goes only through `packages/core`. Every tenant table has `organization_id` and row-level security, and every new route gets a cross-tenant test.
- Take secrets out before anything is stored, logged, sent as an event or returned over MCP.
- Core never imports from `/ee`, and builds and passes its tests without it.
- A failed or partial scan never counts as a pass.
- Every change to governed data writes an audit event in the same transaction, with people stored as ids.
- If a change affects what the Security or AI policy pages say, update `apps/web/src/pages/policies.tsx` in the same pull request.
- Write our own rules. Don't copy from `semgrep-rules` or `opengrep-rules`, whose license restricts commercial hosting.
- Fixture credentials are fake, and fixtures are never deployed.

## Writing

UI text uses plain words and sentence case, and says what to do next. UI values come from `design/tokens.json`, never hardcoded. Every review flow works on a phone from 360px wide. See [the design system](docs/design-system.md).

## Pull requests

- One change per pull request, with tests.
- Say what someone using Palouse would see before and after.
- Link the issue it closes.
