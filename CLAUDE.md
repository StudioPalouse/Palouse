# Palouse

Control plane for apps built with AI builders and low-code tools. Read [SPEC.md](SPEC.md) before changing architecture, and [docs/milestones.md](docs/milestones.md) for what is in scope now.

## Status

Milestone 0. No product code until the spec and design pull request is merged. No code in `/ee` until its license is approved.

## Rules that must not break

- **Never execute scanned code.** No installs, builds or lockfile resolution on it. Scanners run with no network and read-only source.
- **Tenant data only through `packages/core`.** Every tenant table has `organization_id` and row-level security. Every new route gets a cross-tenant test.
- **Redact secrets before** storing, logging, emitting events or returning them over MCP.
- **Core never imports from `/ee`** and must build and pass tests without it.
- **A failed or partial scan never counts as a pass.**
- **Every change to governed data writes an audit event** in the same transaction.
- **No MCP tools that approve, waive, or change policy, standards or design systems.**
- **Closing an outside ticket never resolves a finding or approves a release.**
- Do not bundle `semgrep-rules` or `opengrep-rules`. Their license restricts commercial hosting. Write our own rules.
- Fixture credentials are fake. Fixtures are never deployed.

## Conventions

- TypeScript strict, pnpm workspaces. Zod schemas in `packages/schemas` are the source for API, CLI and MCP types.
- UI values come from `design/tokens.json`. No hardcoded colors or spacing. See [docs/design-system.md](docs/design-system.md).
- Glass is for floating layers only. Tables, code and findings sit on solid surfaces.
- Every review flow works on a phone from 360px wide. See the Phones section of the design system.
- Copyright holder is Studio Palouse. Use no other entity name.
- UI text: plain words, sentence case, and say what to do next.
