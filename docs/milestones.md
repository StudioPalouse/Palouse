# Milestones

Every milestone ends with a demo that runs from a clean checkout and passing tests in CI, on desktop and phone sizes. Issues are tracked in the [Palouse v1 project](https://github.com/orgs/StudioPalouse/projects/5).

| # | Milestone | Done when |
|---|---|---|
| 0 | **Spec and design** | SPEC.md, design tokens and screen mocks are approved. No product code before this |
| 1 | **Registry, Git ingest, scanner pipeline** | `docker compose up`, point at a repo to register an app with its details filled in, and see normalized findings. All three fixture apps produce exactly their expected findings, and the scanner escape tests pass |
| 2 | **AI-app rules and URL checks** | The rule pack catches every planted flaw in the fixtures and stays quiet on the fixed copy of each. A URL-only app can be registered and checked. SSRF tests pass. The systems list can come from Patch |
| 3 | **Policy, approvals, collaboration** | A pull request that adds a leaked key gets a failing check. A reviewer comments on and approves a business-critical release from a phone. The audit chain verifies |
| 4 | **Design systems and building standards** | Set up a design system from tokens, npm or Storybook, publish a standard, see violations of both in a fixture, and export working agent instruction files |
| 5 | **MCP, events, webhooks** | Two different coding agents connect to the same Palouse, build a screen that passes conformance, register the app and fetch its results. A signed webhook arrives for each event type |
| 6 | **Hosted, GitLab, `/ee`** | Hosted version is live, open to anyone with a work email, with manual backups that have been test-restored. GitLab reaches parity with GitHub, and core builds without `/ee` |
| 7 | **IT tool integrations** | A critical finding opens a Zendesk ticket, and the ticket updates when the finding resolves. ServiceNow passes the same tests. ServiceNow can also be the source of the systems list |

## Milestone 1 fixtures

Each fixture has an `expected-findings.json`, so the pipeline is tested on both what it finds and what it should not report. All credentials are fake and match no live service.

| Fixture | Planted flaws |
|---|---|
| `fixtures/react-supabase` | Service-role key in client code, table without row-level security, always-true policy |
| `fixtures/nextjs` | Route handler with no auth check, wildcard CORS, no security headers, vulnerable dependency |
| `fixtures/python-api` | Unauthenticated FastAPI route, SQL built from strings, committed secret, vulnerable dependency |

Each fixture also has a fixed copy (`react-supabase-fixed` and so on) with every flaw fixed, which the rules have to stay quiet on.

Milestone 1 proves the pipeline with the four scanners and a few starter Opengrep rules. Flaws that need the full rule pack are listed as expected in Milestone 2.

## Risks to settle early

1. ~~Blocking all network egress on a Fly Machine.~~ Settled: it takes two layers. See [scanner isolation](scanner-isolation.md).
2. False positives from the unauthenticated-route rule. Confidence levels and the fixed copies of each fixture keep this measurable.
3. Scanner memory use on small machines, which decides the hosted scan machine size.
