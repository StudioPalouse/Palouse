# How good is the AI review?

Six small apps, each with a planted problem, something that only looks like one, or both. None of them is ever run or deployed. `expected.json` beside each app says what should be found, and the review never sees it.

```
docker build -f scanner/Dockerfile -t palouse-scanner .
docker run --rm -v palouse-scan-dev:/data palouse-scanner node /scanner/refresh.ts
ANTHROPIC_API_KEY=... node evals/review/run.ts --runs 3
```

It scans every app with the real scanner, then reviews it several times, because a model's answers vary. It prints what the scanners found alone ("before") next to scanners and review together ("after"), and writes everything to `evals/review/results/`, which isn't committed. This uses the API and costs money. `--case file-drop` runs one app.

`--via claude-code` asks through the `claude` command on your own machine, for people without an API key. It sends the same questions, but wrapped by Claude Code, so times and costs differ from what Palouse would see.

Files ending in `.fixture` lose that ending before the scan. It keeps GitHub from reporting the flawed packages as ours.
