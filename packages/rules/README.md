# Palouse rules

Our own Opengrep rules, for flaws that one file is enough to show. Opengrep reads one file at a time, so checks that need several are code in `scanner/src/checks`: routes with no sign-in check, Supabase migrations, Firebase rules, secret keys in code that browsers get, which other sites may read an answer, and security headers. They run as a scanner named `palouse`. We don't bundle `semgrep-rules` or `opengrep-rules`, because their licenses restrict commercial hosting, so nothing here may be copied from them.

Each rule needs:

- an id that starts with `palouse-`, and a message that says what's wrong and what to do, in plain words
- `metadata.title`, a short name for lists
- `metadata.category`: `code` or `config`
- `metadata.confidence`: `high`, `medium` or `low`
- a planted flaw in `fixtures/`, and a safe version nearby that it must stay quiet on
