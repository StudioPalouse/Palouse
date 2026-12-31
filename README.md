# Palouse

A control plane for the apps your company builds with AI app builders, coding agents and low-code tools, and for the systems those apps depend on. IT and security teams use it to see what exists, scan it and decide what can be released. Builders and their agents use it to learn how your company builds before they start. Everyone else can look up a system, get help with it and ask for a new tool.

**Status:** early development. Today you can add an app by pointing at its GitHub repo, see which systems it depends on, scan its code for leaked secrets, unsafe code and packages with known flaws, invite people with roles, and see a tamper-evident activity log. You can also turn on [modules](#modules) to look after the rest of what your company runs on. Rules for AI-built apps come next. See [the milestones](docs/milestones.md) and [the specification](SPEC.md).

## Quickstart

You need Docker.

```bash
git clone https://github.com/StudioPalouse/palouse.git
cd palouse
scripts/setup.sh you@your-company.com
docker compose up
```

`setup.sh` makes random passwords and saves them in `.env`. Keep a copy of that file somewhere safe.

Find the invitation link in the output, open it, name your organization and create your account. Palouse runs at http://localhost:3100, on your machine only. It downloads its list of known vulnerabilities in the first few minutes, so give it that long before your first scan.

Before other people can reach it, set these in `.env`, then run `docker compose up -d`:

- `PALOUSE_BASE_URL` to the `https://` address people will use
- `PALOUSE_CLIENT_IP_HEADER` to the header your reverse proxy puts the visitor's address in
- `ANTHROPIC_API_KEY`, only if you want the optional AI review. An admin still has to turn it on, and scans then send code to Anthropic
- `RESEND_API_KEY` and `MAIL_FROM` to send email. Without them, you pass invitation links on yourself

To update to a new version:

```bash
git pull
docker compose up -d --build
```

Without `--build`, the old version keeps running. Back up first. [Running your own Palouse](docs/self-hosting.md) covers backups, moving to another server and changing passwords.

### Modules

An admin picks these during setup, and can change them later under **Organization**. They start off, and turning one off keeps its data.

| Module | What it adds |
| --- | --- |
| Systems | The systems you run on, with owners, where to get help, status updates, people and teams. The other modules need it |
| Services | Outside services such as payroll or benefits, listed apart from systems |
| Vendors | Who you buy from, with contacts and their systems |
| Use cases | What people do with your systems |
| Artifacts | The flows, forms, bots and reports built on them |
| Security incidents | Incidents at your vendors and systems, and what each one meant for you |
| AI governance | Requests for AI tools, a council that decides, and a list of what's allowed |

To fill in the list, pick from well-known systems, import a CSV file, or connect [Microsoft Entra](docs/operations.md#microsoft-entra).

### API tokens

Make a token on your account page to use the API from a script. It's read-only unless you choose otherwise.

```bash
curl -H "Authorization: Bearer $PALOUSE_TOKEN" http://localhost:3100/api/v1/apps
```

### Code that isn't on GitHub

Some app builders only let you download the code. Add the app by hand, then upload the zip on its page. To send a folder from your computer or a script, use the [command line tool](https://www.npmjs.com/package/palouse), which needs Node 22.13 or later and git:

```bash
npx palouse login --url http://localhost:3100
npx palouse push --app "Invoice matcher" ~/Downloads/invoice-matcher
```

It follows `.gitignore`, never sends `.env` files, and shows what it will send before it does. Then it waits for the scan and lists what's open. In a script, set `PALOUSE_TOKEN` and `PALOUSE_URL`, and add `--yes`. The token has to be one that can read and write.

### Your own scanners

Palouse can take in what CodeQL, Snyk or another scanner found, as SARIF 2.1.0. Link the app to its GitHub repo, then make a token on your account page with **Send scan results** and choose the app. Send the file with the commit and branch that the scanner looked at:

```bash
codeql database analyze ./codeql-db --format=sarif-latest --output=results.sarif
# or
snyk code test --sarif-file-output=results.sarif

gzip -c results.sarif | curl --fail-with-body -X POST --data-binary @- \
  -H "Authorization: Bearer $PALOUSE_RESULTS_TOKEN" \
  "$PALOUSE_URL/api/v1/apps/$APP_ID/results?tool=codeql&commit=$(git rev-parse HEAD)&branch=main"
```

`APP_ID` is at the end of the app's address in Palouse. In GitHub Actions, keep the token as a secret, and use `$GITHUB_SHA` and `$GITHUB_REF`. For a pull request, `$GITHUB_REF` is enough for Palouse to keep the results with it.

Give each scan its own name in `tool`, because a new result replaces the last one with that name. If CodeQL runs once for each language, use names such as `codeql-python` and `codeql-javascript`. A release rule can then ask for one: `scanner:codeql-python`.

### Assistants and coding agents

Add `http://localhost:3100/mcp` to your agent as an MCP server, with the address of your own Palouse. It asks you to sign in, and you choose what it can do. It can look up systems, owners, vendors, incidents and AI tools, once an admin has turned on the Systems module. Disconnect it on your account page.

Signing in needs `https`, or Palouse on your own computer. Anywhere else, give the agent an API token instead.

### Private repos

Public GitHub repos work straight away. To read private ones, create a GitHub App for your install. It needs Node 24 or later:

```bash
node scripts/github-app.ts --org your-company
docker compose up -d
```

GitHub shows what the app can do before you agree, and the settings go in `.env`. `docker compose restart` wouldn't read them. Then open Palouse, choose **Add app** and **Connect GitHub**.

## Development

Node 24 or later, pnpm and Docker.

```bash
pnpm install
pnpm dev         # starts the database, server and web app at http://localhost:3101
pnpm test        # needs the database: pnpm db:up
pnpm e2e         # builds the container and tests it in a browser
```

To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Everything outside `/ee` is licensed under [AGPL-3.0](LICENSE). `/ee` will hold commercial features under a [separate license](ee/LICENSE), which is still a draft.

Copyright Studio Palouse.
