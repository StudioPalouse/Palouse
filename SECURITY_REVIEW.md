# Security review for Palouse pull requests

Use this process for changes to Palouse, including migrations, dependencies, workflows and deployment files. [AGENTS.md](AGENTS.md) gives automated reviewers the rules. [THREAT_MODEL.md](THREAT_MODEL.md) explains what is at risk. A person makes the merge decision.

## What protects main

GitHub enforces the following checks independently of AI availability. Keep the job names in sync with [branch protection](https://github.com/StudioPalouse/Palouse/settings/branches). A workflow file alone cannot make a check required.

| Control | What it checks |
| --- | --- |
| [CI](.github/workflows/ci.yml) | Require `check` for lint, types and dependency audit, `test` for the full suite and build without `ee/`, `scanner` for isolation and fixture results, and `browser` for end-to-end tests. The scanner job checks sample apps. |
| [Dependency review](.github/workflows/dependency-review.yml) | Require `dependency-review` on PRs. It compares the base and head dependency graphs and blocks newly introduced High and Critical vulnerabilities in runtime, development and unknown scopes. It uses read-only permissions without checking out PR code. |
| [CodeQL](https://github.com/StudioPalouse/Palouse/rules/30636052) | Keep GitHub code scanning enabled for JavaScript and TypeScript, Python and Actions. The ruleset requires analysis and blocks new High and Critical security alerts in the diff. |
| Secret scanning and push protection | Keep both enabled. Push protection blocks supported secrets at push time. Review alerts privately. |

GitHub's [code scanning rules](https://docs.github.com/en/code-security/concepts/code-scanning/merge-protection) have exceptions, including Dependabot PRs with default setup and merge queues. Require dependency review and CI on bot PRs too. For changes outside CodeQL coverage, review the affected paths manually. Before enabling a merge queue, add merge group support to required workflows and verify their results.

## Advisory reviews

The [Copilot ruleset](https://github.com/StudioPalouse/Palouse/rules/30636068) requests reviews on all target branches, including drafts and new pushes. Eligibility and usage limits can affect which PRs receive feedback. [Copilot instructions](.github/copilot-instructions.md) describe what to look for. Keep AI out of required checks and approval counts. Missing AI feedback never blocks a merge or establishes that a change is safe.

[CODEOWNERS](.github/CODEOWNERS) routes sensitive changes to a maintainer. A maintainer makes the final decision. With only one maintainer, no independent approval is enforced. When a second maintainer has write access, add them to the relevant ownership rules and require one human approval.

## Review each change

**Author.** Identify the actor, data and permission affected. Describe what should still be denied and link the tests. For a migration, include the effect on existing rows, grants and rollback or recovery. Update the threat model and [customer disclosures](apps/web/src/pages/policies.tsx) when their assumptions change.

**Reviewer.** Trace the changed path from input through authorization, storage, background work and output. Compare permissions with [SPEC.md](SPEC.md) and the base branch. Review changes to instructions, tests, workflows and the threat model themselves. Treat proposed changes to safeguards as part of the diff under review.

**Verify completion.** Inspect required checks and code scanning results on the latest revision. For a missing required check, investigate the workflow or update a PR that predates it. For an intentional scanner fixture, verify the expected findings and fixed copy before triaging the alert. Keep sensitive evidence private and follow [SECURITY.md](SECURITY.md).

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

## Triage and merge

Judge severity by realistic impact, required privileges and exposure. Use these criteria for manual triage. A risk decision cannot override a failed required check.

| Finding | Decision |
| --- | --- |
| Critical or High | Hold the merge for a fix and independent verification. Examples include cross-tenant access, exposed credentials or lost scanner isolation. |
| Medium | Fix before merge or record the remaining risk, mitigation, named owner, due date and explicit maintainer acceptance privately. |
| Low | Track actionable follow-up with an owner. |
| Disputed or duplicate | Record the relevant guard, test or original finding and have the reviewer confirm the disposition. |

Any violation of a required security rule blocks merge regardless of its automated rating. For a fix, add regression coverage and recheck the latest revision. If a credential was exposed, arrange revocation or rotation immediately. Use the [private reporting process](SECURITY.md) for vulnerabilities affecting shipped code.

### Merge checklist

Record only a safe summary on the PR. Keep sensitive evidence in the restricted report.

- [ ] Required CI and dependency review passed for the latest commit.
- [ ] A maintainer checked applicable CodeQL results and reviewed any coverage gaps.
- [ ] Blocking findings are resolved and verified. Any accepted risks have an owner and a due date.
- [ ] A human maintainer reviewed the final changes and decided to merge.

## Check coverage over time

After major architectural changes and periodically between releases, compare merged PRs against completed reviews. Investigate skipped authors, missing runs, stale commits and overdue risk decisions. Revisit the threat model and review interactions across changes that individual diffs might miss.
