# Running the hosted Palouse

Everything is in the Fly.io organization `palouse`, region `sjc`.

|          | Test                                   | Production                         |
| -------- | -------------------------------------- | ---------------------------------- |
| Address  | https://test.palouse.ai                | https://app.palouse.ai             |
| App      | `palouse-test`, stops when idle        | `palouse-prod`, stops when idle    |
| Database | `palouse-test-db`, private, 1GB volume | `palouse-prod-db`, not created yet |

Production has its address and certificate reserved but isn't deployed. Backups are manual for now, to keep costs down. See [Backups](#backups).

## DNS

At Namecheap, on `palouse.ai`. Fly issues the certificates once these resolve.

| Type | Host   | Value                     |
| ---- | ------ | ------------------------- |
| A    | `test` | `66.241.125.109`          |
| AAAA | `test` | `2a09:8280:1::26d:1fdc:0` |
| A    | `app`  | `66.241.124.60`           |
| AAAA | `app`  | `2a09:8280:1::26d:1fdf:0` |

Check with `fly certs check test.palouse.ai -a palouse-test`.

## Secrets

| App      | Secret                                    |                                                                                                               |
| -------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Database | `POSTGRES_PASSWORD`                       | The database owner                                                                                            |
| App      | `MIGRATION_DATABASE_URL`                  | Owner login, used by the release step                                                                         |
| App      | `DATABASE_URL`                            | Restricted login `palouse_app`. The release step creates it with this password                                |
| App      | `BETTER_AUTH_SECRET`                      | Changing it signs everyone out                                                                                |
| App      | `RESEND_API_KEY`                          | A key for this environment only, limited to sending from `palouse.ai`. Without it, emails go to the app's log |
| App      | `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` | Reads private repos. See [GitHub](#github). Without them, only public repos work |
| App      | `PALOUSE_ORG_NAME`, `PALOUSE_ADMIN_EMAIL` | Used once, to create the organization and invite its first admin                                              |

The app machine holds the owner login too, because Fly gives the release step the same secrets as the app. The server refuses to start on it, but someone who took over the machine could use it.

Set secrets from your own terminal, so keys don't end up in chat or shell history:

```bash
fly secrets import -a palouse-test   # paste NAME=value lines, then press Ctrl-D
```

## GitHub

Each environment has its own GitHub App, so test can't reach what production can. This opens GitHub to create one, then saves its settings straight to Fly without showing them:

```bash
node scripts/github-app.ts --url https://test.palouse.ai --org StudioPalouse --fly palouse-test
```

You need to be an owner of the GitHub organization. The app can read contents, metadata and organization membership, and only in the repos you choose when you connect it. For production, add `--public` so customers can install it on their own accounts.

## Deploying

```bash
fly deploy . -c deploy/fly/test.toml --ha=false
```

The release step updates the database first. If it fails, the old version keeps running.

## Backups

Take one before every deploy that changes the database, and on a regular schedule once real people use it. Anything since the last backup is lost if the volume fails.

```bash
umask 077 && mkdir -p ~/palouse-backups
fly ssh console -q -a palouse-test-db -C "pg_dump -U palouse palouse" > ~/palouse-backups/palouse-test-$(date +%Y%m%d-%H%M%S).sql
```

A complete file ends with `PostgreSQL database dump complete`. To check that it restores, load it into an empty local database:

```bash
docker exec palouse-db-1 createdb -U palouse restore_check
docker exec -i palouse-db-1 psql -v ON_ERROR_STOP=1 -qU palouse restore_check < ~/palouse-backups/FILE.sql
docker exec palouse-db-1 dropdb -U palouse restore_check
```

These files hold customer data, so keep them on an encrypted disk and out of the repo.

## First admin

After `PALOUSE_ADMIN_EMAIL` and `RESEND_API_KEY` are set, this creates the organization and emails the invitation. It does nothing once anyone has an account. Until then, running it again sends a fresh link.

```bash
fly ssh console -a palouse-test -C "node apps/server/src/migrate.ts"
```

## Useful commands

```bash
fly logs -a palouse-test
fly ssh console -a palouse-test-db -C "psql -U palouse palouse"
```
