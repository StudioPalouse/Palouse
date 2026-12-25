# Palouse

A control plane for the apps your company builds with AI app builders, coding agents and low-code tools. IT and security teams use it to see what exists, scan it and decide what can be released. Builders and their agents use it to learn how your company builds before they start.

**Status:** early development. Today you can add an app by pointing at its GitHub repo, see which systems your apps depend on, invite people with roles, scan its code for leaked secrets, unsafe code and packages with known flaws, and see a tamper-evident activity log. Rules for AI-built apps come next. See [the milestones](docs/milestones.md) and [the specification](SPEC.md).

## Quickstart

You need Docker.

```bash
git clone https://github.com/StudioPalouse/palouse.git
cd palouse
docker compose up
```

Find the invitation link in the output, open it, and create your account. Palouse runs at http://localhost:3100, on your machine only.

Before other people can reach it, copy `.env.example` to `.env` and set:

- `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` and `BETTER_AUTH_SECRET` to long random values from `openssl rand -hex 32`. Set the database passwords before the first start
- `PALOUSE_BASE_URL` to the `https://` address people will use, and `PALOUSE_ADMIN_EMAIL` to yours
- `PALOUSE_CLIENT_IP_HEADER` to the header your reverse proxy puts the visitor's address in
- `ANTHROPIC_API_KEY`, only if you want the optional AI review. An admin still has to turn it on, and scans then send code to Anthropic
- `RESEND_API_KEY` to send email. Without it, you pass invitation links on yourself

### Private repos

Public GitHub repos work straight away. To read private ones, create a GitHub App for your install, then restart. It needs Node 24 or later:

```bash
node scripts/github-app.ts --org your-company
```

GitHub shows what the app can do before you agree, and the settings go in `.env`. Then open Palouse, choose **Add app** and **Connect GitHub**.

## Development

Node 24 or later, pnpm and Docker.

```bash
pnpm install
pnpm dev         # starts the database, server and web app at http://localhost:3101
pnpm test        # needs the database: docker compose up -d db
pnpm e2e         # builds the container and tests it in a browser
```

## License

Everything outside `/ee` is licensed under [AGPL-3.0](LICENSE). `/ee` will hold commercial features under a [separate license](ee/LICENSE), which is still a draft.

Copyright Studio Palouse.
