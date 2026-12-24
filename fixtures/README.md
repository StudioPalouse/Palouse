# Vulnerable sample apps

Broken on purpose, to test the scanner. **Never install, run or deploy them.** Every credential is made up and matches no live service.

Each has an `expected-findings.json`, which `scripts/check-fixtures.sh` compares with a real scan:

- `findings` has to match exactly: nothing missing, and nothing extra.
- `packages` lists known flaws in each package. All of them have to be found. New ones may turn up as the public databases grow, but only in these packages.
- `later` lists planted flaws that the Milestone 2 rules will catch.

`expected-findings.json` is left out of the scan.
