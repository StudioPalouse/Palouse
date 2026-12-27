# Vulnerable sample apps

Broken on purpose, to test the scanner. **Never install, run or deploy them.** Every credential is made up and matches no live service.

Each has an `expected-findings.json`, which `scripts/check-fixtures.sh` compares with a real scan:

- `findings` has to match exactly: nothing missing, and nothing extra.
- `packages` lists known flaws in each package. All of them have to be found. New ones may turn up as the public databases grow, but only in these packages.
- `later` lists planted flaws that the Milestone 2 rules will catch.

`expected-findings.json` is left out of the scan.

## Fixed copies

Each app has a fixed copy beside it, such as `react-supabase-fixed`: the same app, with every planted flaw fixed the way we'd tell a builder to fix it. Rules have to stay quiet on these. Their `expected-findings.json` says `"fixed": true` and expects no findings.

- Code findings have to match exactly, so any finding in a fixed copy fails the check.
- A package can get a new flaw at any time, so a package finding in a fixed copy is printed as a warning and doesn't fail the check. If one turns up, update the package or drop it. Fixed copies use as few packages as they can for this reason.
