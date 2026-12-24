# Security

## Reporting a problem

Please don't open a public issue. Use [Report a vulnerability](https://github.com/StudioPalouse/palouse/security/advisories/new), which only the maintainers can see. Say what you found, how to reproduce it, and which version or address it affects.

Test only against your own copy of Palouse. Don't test the hosted version, look at other people's data, or run anything that slows it down.

## Supported versions

Palouse is in early development. Only the latest commit on `main` gets fixes.

## How Palouse protects data

Customers can read a plain-language summary and our AI policy in Palouse, under Organization settings. The text is in [policies.tsx](apps/web/src/pages/policies.tsx).

[SPEC.md](SPEC.md) covers tenant isolation, the audit log and how scanned code is contained. [docs/scanner-isolation.md](docs/scanner-isolation.md) has the test results behind the scanner's design.
