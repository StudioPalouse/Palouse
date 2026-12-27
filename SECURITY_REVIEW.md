# Security review for Palouse pull requests

Use this process for changes to Palouse, including migrations, dependencies, workflows and deployment files. [AGENTS.md](AGENTS.md) gives automated reviewers the rules. [THREAT_MODEL.md](THREAT_MODEL.md) explains what is at risk. A person makes the merge decision.

## Configure the repository

The following settings are recommendations. Committing this file does not enable reviews or change GitHub branch protection.

1. Check who can read PRs before enabling automatic posting. [Security Review](https://learn.chatgpt.com/docs/security/security-review) posts qualifying findings to everyone who can read the PR. Raising the severity threshold still exposes the most serious findings. If that audience is too broad, use private review and follow [SECURITY.md](SECURITY.md).
2. Where posting is appropriate, select `StudioPalouse/Palouse` in [Codex review settings](https://chatgpt.com/settings/code-review). Enable automatic Code Review for **All PRs**. Separately enable **Auto security review**, select **All PRs** and **On every push**, and set the threat model path to `THREAT_MODEL.md`. This includes PRs from outside the ChatGPT workspace. Start at **Medium** severity for private PRs.
3. Protect `main` with required CI checks and at least one independent human approval. Verify coverage with a teammate's PR and a follow-up push. Confirm that the security task completed for the latest commit and that the reviewer can open the report. Check GitHub's actual required checks separately.

## Review each change

**Author.** Identify the actor, data and permission affected. Describe what should still be denied and link the tests. For a migration, include the effect on existing rows, grants and rollback or recovery. Update the threat model and [customer disclosures](apps/web/src/pages/policies.tsx) when their assumptions change.

**Reviewer.** Trace the changed path from input through authorization, storage, background work and output. Compare permissions with [SPEC.md](SPEC.md) and the base branch. Review changes to instructions, tests, workflows and the threat model themselves. Treat proposed changes to safeguards as part of the diff under review.

**Verify completion.** Match the reviewed commit to the current PR head. Inspect the Codex task status and Security Report. An empty comment thread proves neither completion nor absence of findings. For a missing or stale run, request `@codex security review` where posting is appropriate. Use `@codex review` for general review. If automation is unavailable or posting would expose sensitive details, have a second person review the affected boundaries privately and record the coverage gap and outcome.

## Choose evidence for the change

Use synthetic data on your own copy. Never test against the hosted service or another person's data. Start local PostgreSQL with `pnpm db:up` before Vitest. For example, run `pnpm exec vitest run apps/server/test/isolation.test.ts` for the isolation suite.

| Changed area | Evidence to look for |
| --- | --- |
| Tenant routes, schema, search or modules | Extend [isolation tests](apps/server/test/isolation.test.ts). Prove an allowed request works, then deny the same access across tenants. Check denied writes leave no changes. Test lower roles, disabled modules, removed owners and indirect visibility through counts or search. |
| Sign-in, sessions, staff or API tokens | Use [server tests](apps/server/test) for two-step sign-in, staff, API tokens and security. Exercise expired or revoked credentials, changed roles, mixed cookie and token requests, and restricted database logins as applicable. |
| Governed writes and background jobs | Check [audit](apps/server/test/audit.test.ts) and [job](apps/server/test/jobs.test.ts) coverage for attribution, privacy, transaction failure and retries. Verify stale work cannot overwrite a newer result. |
| Repository access, scanner and AI | Check [GitHub](apps/server/test/github.test.ts), [scan](apps/server/test/scans.test.ts), [scanner](scanner/test), [SARIF](packages/sarif/test) and [review](packages/review/test) tests. Exercise denied access, redaction, opt-out, tool failure, incomplete results and cleanup. Use fake providers. |
| Isolation, rules or scanner images | Run the scanner CI job or follow [fixture setup](scripts/check-fixtures.sh). Check the isolation probe's unprotected control and both planted and fixed examples. For hosted isolation changes, verify both layers in an authorized, disposable test environment per [scanner isolation](docs/scanner-isolation.md). |
| Dependencies, CI or deployment | Inspect lockfile and pin changes, workflow permissions, untrusted PR inputs, secret exposure and image contents. Check [operations](docs/operations.md) and [self-hosting](docs/self-hosting.md) for deployment differences. |

[CI](.github/workflows/ci.yml) runs lint, type checking, dependency audit, tests and build without `ee/`, scanner fixtures and browser tests. The fixture job runs Palouse against sample apps. It does not establish security coverage of the Palouse diff.

## Triage and merge

Judge severity by realistic impact, required privileges and exposure. The following are recommended merge criteria.

| Finding | Decision |
| --- | --- |
| Critical or High | Hold the merge for a fix and independent verification. Examples include cross-tenant access, exposed credentials or lost scanner isolation. |
| Medium | Fix before merge or record the remaining risk, mitigation, named owner, due date and explicit maintainer acceptance privately. |
| Low | Track actionable follow-up with an owner. |
| Disputed or duplicate | Record the relevant guard, test or original finding and have the reviewer confirm the disposition. |

Any violation of a required security rule blocks merge regardless of its automated rating. For a fix, add regression coverage and recheck the latest revision. If a credential was exposed, arrange revocation or rotation immediately. Use the [private reporting process](SECURITY.md) for vulnerabilities affecting shipped code.

### Merge checklist

Record only a safe summary on the PR. Keep sensitive evidence in the restricted report.

- [ ] CI passed for the latest commit.
- [ ] A reviewer checked the security report for that commit or documented the manual review and any gaps.
- [ ] Blocking findings are resolved and verified. Any accepted risks have an owner and a due date.
- [ ] An independent human reviewer approved the final changes.

## Check coverage over time

After major architectural changes and periodically between releases, compare merged PRs against completed reviews. Investigate skipped authors, missing runs, stale commits and overdue risk decisions. Revisit the threat model and review interactions across changes that individual diffs might miss.
