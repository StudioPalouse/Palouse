# Running the hosted Palouse

Everything is in the Fly.io organization `palouse`, region `sjc`.

|          | Test                                   | Production                         |
| -------- | -------------------------------------- | ---------------------------------- |
| Address  | https://test.palouse.ai                | https://app.palouse.ai             |
| App      | `palouse-test`, stops when idle        | `palouse-prod`, stops when idle    |
| Database | `palouse-test-db`, private, 1GB volume | `palouse-prod-db`, private, 1GB volume |
| Release  | `palouse-test-release`, no address     | `palouse-prod-release`, no address |

Backups are manual for now, to keep costs down. See [Backups](#backups).

## DNS

At Namecheap, on `palouse.ai`. Fly issues the certificates once these resolve.

| Type | Host   | Value                     |
| ---- | ------ | ------------------------- |
| A    | `test` | `66.241.125.109`          |
| AAAA | `test` | `2a09:8280:1::26d:1fdc:0` |
| A    | `app`  | `66.241.124.60`           |
| AAAA | `app`  | `2a09:8280:1::26d:1fdf:0` |

Check with `fly certs check test.palouse.ai -a palouse-test`.

The admin portal needs `A` and `AAAA` records for `admin` too. `scripts/admin-app.sh` prints them.

## Admin portal

https://admin.palouse.ai looks after the organizations on app.palouse.ai. It runs in `palouse-prod-admin` and stops when idle. There's none for test: use `pnpm dev:admin` to try changes.

Set it up once:

1. Run `scripts/admin-app.sh`. It creates the app, its secrets and its certificate, and prints the DNS records to add at Namecheap.
2. Make a Resend key that can only send from `palouse.ai`, and set it with `fly secrets import --stage -a palouse-prod-admin`.
3. Run `scripts/deploy.sh prod`, which deploys the customer app and then the portal.
4. Open the site, choose **Forgot your password?** and enter the address in `PALOUSE_STAFF_EMAIL`, in `deploy/fly/admin.toml`. Choose a password from the link you get, sign in, and set up two-step sign-in.

`PALOUSE_STAFF_EMAIL` only matters while nobody has access. After that, add and remove people on the portal's **Staff** page.

Its accounts have nothing to do with customer accounts, even with the same email address. If the only person with access loses their phone and backup codes, use the owner login:

```sql
begin;
delete from staff.two_factor where user_id = (select id from staff."user" where email = 'person@example.com');
delete from staff.session where user_id = (select id from staff."user" where email = 'person@example.com');
update staff."user" set two_factor_enabled = false where email = 'person@example.com';
commit;
```

Sign-ins to the portal are recorded in `staff.security_event`, and changes in `staff.action`.

## Secrets

| App      | Secret                                    |                                                                                                               |
| -------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Database | `POSTGRES_PASSWORD`                       | The database owner                                                                                            |
| Release | `MIGRATION_DATABASE_URL` | Owner login. Only this app holds it, and it has no machine except during a deploy |
| App, release | `DATABASE_URL` | Restricted login `palouse_app`. The release step creates it with this password |
| App      | `BETTER_AUTH_SECRET`                      | Changing it signs everyone out and breaks everyone's two-step sign-in. See [Two-step sign-in](#two-step-sign-in) |
| App | `PALOUSE_SCAN_TOKEN` | Manages the scan app and nothing else. `scripts/scan-app.sh` sets it |
| App, release | `RESEND_API_KEY` | A key for this environment only, limited to sending from `palouse.ai`. The server won't start without it |
| Admin portal | `DATABASE_URL`, `BETTER_AUTH_SECRET` | Its own login `palouse_staff`, and its own secret. `scripts/admin-app.sh` sets them |
| Admin portal | `RESEND_API_KEY` | Its own key, limited to sending from `palouse.ai`. `scripts/deploy.sh` skips the portal until it's set |
| Release, production | `STAFF_DATABASE_URL` | The same login. The release step creates it with this password. Without it, nobody can use that login |
| App      | `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` | Reads private repos. See [GitHub](#github). Without them, only public repos work |
| App      | `GITHUB_APP_WEBHOOK_SECRET` | Optional. Proves that a message came from GitHub. See [What GitHub tells Palouse](#what-github-tells-palouse) |
| App | `PALOUSE_ENTRA_CLIENT_ID`, `PALOUSE_ENTRA_CLIENT_SECRET` | Optional. Lets admins find the apps their company signs in to. See [Microsoft Entra](#microsoft-entra). Set both or neither |
| App | `ANTHROPIC_API_KEY` | Optional. Lets admins turn on the AI review. See [AI review](#ai-review) |
| Release, production | `PALOUSE_PRINT_EMAILS` | `true`, so this app needs no mail key. It only sends mail to invite a first admin, and production has open sign-ups instead |
| Release, closed sign-ups only | `PALOUSE_ORG_NAME`, `PALOUSE_ADMIN_EMAIL` | Used once, to create the organization and invite its first admin |

The server refuses to start if it's given the owner login, either as `DATABASE_URL` or as `MIGRATION_DATABASE_URL`. Only people in the Fly organization can start a release.

Set secrets from your own terminal, so keys don't end up in chat or shell history:

```bash
fly secrets import -a palouse-test   # paste NAME=value lines, then press Ctrl-D
```

## GitHub

Each environment has its own GitHub App, so test can't reach what production can. This opens GitHub to create one, then saves its settings straight to Fly without showing them:

```bash
node scripts/github-app.ts --url https://test.palouse.ai --org StudioPalouse --fly palouse-test
```

You need to be an owner of the GitHub organization. The app can read contents, metadata, pull requests and organization membership, and write checks, which show results on commits. That's only in the repos you choose when you connect it, and it can't change code. For production, add `--public` so customers can install it on their own accounts.

### What GitHub tells Palouse

GitHub sends a message to `/api/v1/hooks/github` when Palouse is uninstalled or paused, when a repo is added or taken away, when a repo is renamed, moved, deleted or made private, and when a branch or a pull request gets new code. Palouse checks the signature, notes which connection or app it's about, and asks GitHub how things are now. It uses and keeps nothing else from the message. Without a secret the address answers 404, and the nightly scan finds out instead.

A new app is set up for this. One made earlier isn't, and doesn't have to be made again:

```bash
node scripts/github-app.ts --update --app <name> --url https://test.palouse.ai --org StudioPalouse --fly palouse-test
```

The name is the last part of the address of the app's page on GitHub. The script opens a page with an address and a secret to paste into the app's settings, and saves the secret to Fly. Nobody who installed the app has to approve anything.

An app that already sends messages, but not about new code, needs this under **Permissions & events**:

1. Under **Subscribe to events**, tick **Push**. Until then, new code is scanned at night. Nobody has to approve this.
2. Under **Repository permissions**, set **Pull requests** to read-only. Then tick **Pull request** under **Subscribe to events**. GitHub asks everyone who installed the app to approve the new permission. Until they do, their pull requests aren't scanned and everything else goes on.
3. Under **Repository permissions**, set **Checks** to read and write, and tick **Check run** and **Check suite** under **Subscribe to events**. This also needs approval, so change it together with step 2 and people are only asked once. Until then, results don't show on GitHub, and Palouse says so on the app's page and where GitHub is connected.

GitHub lists what it sent under **Advanced** in the app's settings, and can send one again for 3 days. A message that was already handled does nothing the second time. To change the secret, run the same command again. Messages sent between the two steps are refused, so send those again.

### Automatic scans

- **New code:** a push to a branch that an app is linked to starts a scan of the newest commit. Several quick pushes become one scan. An app gets 10 of these an hour and an organization 200 a day, apart from the limits on people. The nightly scan catches up on the rest.
- **Pull requests:** new code in a pull request into a linked branch starts a scan of that code, also when it comes from a fork. The result stays apart from the app's findings. An app gets 20 of these an hour and an organization 200 a day.
- **Every night at 09:00 UTC:** each app that was scanned from a repo before. It's skipped when neither its code nor the list of known flaws has changed.
- Scans run one at a time. The ones that people ask for go first, then pull requests, then new code on a linked branch, then the nightly ones.

## Microsoft Entra

With an app of our own at Microsoft, a customer's admin can connect their tenant and pick which of its apps to add as systems. Without one, Palouse doesn't offer it. Each Palouse, such as test and production, needs its own app.

Make it in the [Microsoft Entra admin center](https://entra.microsoft.com), under **App registrations**:

1. Choose **New registration**. Call it Palouse, and pick accounts in any organizational directory (multitenant).
2. Add a **Web** redirect URI: `https://<your address>/api/v1/integrations/entra/callback`.
3. Under **API permissions**, add the Microsoft Graph **application** permission `Application.Read.All`. Remove the delegated `User.Read` that's there to start with.
4. In the **Manifest**, set `"groupMembershipClaims": "DirectoryRole"`. Without it, Microsoft doesn't say who is an admin, and Palouse refuses every connection.
5. Under **Certificates & secrets**, make a client secret. Note when it expires.
6. Set `PALOUSE_ENTRA_CLIENT_ID` (the application id) and `PALOUSE_ENTRA_CLIENT_SECRET`.

The secret can read the list of apps in every tenant that approved Palouse, so treat it like the GitHub key. To change it, make a second one, set it, check that **Look for apps** still works, and delete the first. If it leaks, delete it at Microsoft right away.

A customer who disconnects in Palouse makes us forget their tenant. To take away the permission too, their Microsoft admin deletes Palouse under **Enterprise applications**.

## Connected agents

Assistants and coding agents sign in at `/mcp`. There's nothing to set up. To check that an environment answers:

```bash
curl https://test.palouse.ai/.well-known/oauth-protected-resource/mcp
```

It shows the address of that environment. People and admins disconnect agents in Palouse. To end every agent's access at once, run `delete from agent_connection` with the owner login. It takes effect on each agent's next request.

## Deploying

```bash
scripts/deploy.sh test
```

This builds one image, backs up the database to `~/palouse-backups` on your computer, runs the image once in the release app to update the database, then deploys it. If the backup or the update fails, the old version keeps running.

If `scripts/scan-app.sh` has been run, it also builds the scanner from the same code.

## Scans

Each scan runs on a Fly machine of its own, in `palouse-test-scan` or `palouse-prod-scan`. The server starts it, sends it the code, reads the result and destroys it. Nothing runs between scans. If the server stops during a scan, the scan goes back in the queue and the next server starts it again. The server doesn't stop for being idle while scans are waiting. The app keeps one 6GB volume with the lists of known vulnerabilities. A scan refreshes them first if they're over a day old, which adds about three minutes. A scan takes under a minute otherwise, and costs a small fraction of a cent. The volume is about $0.90 a month. Volumes attach to one machine, so scans run one at a time.

Set it up once, then deploy:

```bash
scripts/scan-app.sh test
scripts/deploy.sh test
```

This gives the server a key that can only manage the scan app, and creates the network policy that cuts scan machines off. The key works for a year. Run both commands again to replace it. If the policy is missing, scan machines refuse to take any code. See [scanner isolation](scanner-isolation.md).

If scans fail, look at `fly logs -a palouse-test` first, then `fly logs -a palouse-test-scan`. The server clears away scan machines that were left behind when the next scan starts.

## Background jobs

Work that happens later or on a schedule, like the daily clean-up, waits in the `job` table and runs inside the server. A job that fails is tried five times over about an hour and a half. After that it shows on the **Activity** page of the admin portal, which also says when jobs are over an hour late.

The server stops when nobody is using it, so something has to wake it. A small Fly machine in an app of its own opens the site every hour, and the server then runs whatever is due. That app holds no secrets. Set it up once for each environment:

```bash
scripts/wake-up.sh prod
```

Fly picks the minute, and can skip a run when it's short of machines. Work that's missed runs an hour later, or as soon as someone visits. Don't use this for work that has to happen at an exact time.

To see why jobs failed, use the owner login:

```sql
select id, type, organization_id, attempts, error, finished_at from job where status = 'failed' order by finished_at desc;
```

`error` is one of our own messages. `fly logs` has the details from when it happened. After fixing the cause, run one again. It starts within a minute, or when the server next wakes up:

```sql
update job set status = 'queued', attempts = 0, run_at = now(), finished_at = null where id = '...' and status = 'failed';
```

Finished jobs are deleted after 7 days, and failed ones after 90.

## AI review

After the scanners finish, Claude can read the code, look for problems that fixed rules miss, set priorities and rule out false alarms. Two switches have to be on: the server needs `ANTHROPIC_API_KEY`, and an admin has to turn it on for their organization. Until then no code goes to Anthropic.

Use a key from a workspace that's only for Palouse, with a spending limit. The default model, `claude-opus-5-6`, needs an Anthropic organization with 30-day data retention. If yours has zero retention, set `PALOUSE_REVIEW_MODEL=claude-opus-5-5`. What customers are told is on the AI policy page, so change both together.

It costs about 10 to 20 cents a scan for a small app. A repo at the size limit, which Palouse itself is, used 566,000 tokens in and 29,000 out over four minutes. That's about $2.85 at list prices.

If the review fails, the scan counts as failed. The scanners' findings are still saved. The scan page says what went wrong. [evals/review](../evals/review/README.md) measures how good the review is. Run it after changing the prompts or the model.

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

To restore into a new database server, make the logins for the app and the admin portal first, or the restore stops where the file gives them access. The next deploy sets their passwords:

```bash
docker exec NEW_DB psql -U palouse palouse -c 'create role palouse_app; create role palouse_staff'
```

These files hold customer data, so keep them on an encrypted disk and out of the repo.

## Signing up

`PALOUSE_SIGN_UP = "open"` in `deploy/fly/*.toml` lets anyone with a work email create an organization. The list of personal mail services it refuses is in `packages/core/src/work-email.ts`. The emailed link works for 24 hours. The first person from a domain becomes the admin, and later ones ask that admin to let them in.

If the wrong person signed up first for a company, check who's asking some other way than email. Then open the organization in the admin portal and choose **Release domain**, so the right person can sign up. On test, use the owner login:

```sql
update organization set domain = null where domain = 'ridgeline-freight.com' and deleted_at is null;
```

Accounts with personal addresses that existed before this keep working. To close sign-ups, set it to `invite` and deploy.

## First admin

Only needed when sign-ups are closed.

After `PALOUSE_ADMIN_EMAIL` and `RESEND_API_KEY` are set on the release app, a deploy creates the organization and emails the invitation. It does nothing once anyone has an account. Until then, running it again sends a fresh link.

```bash
scripts/deploy.sh test
```

## Deleted organizations

An admin can delete their organization from its settings page. It closes to everyone at once, its GitHub connections are removed, and its admins get an email. The data stays for six months. After that, the server's daily clean-up erases it, along with accounts that belonged to nothing else.

To bring one back before then, check who's asking some other way than email, then open it in the admin portal and choose **Restore**. An admin has to connect GitHub again afterwards. On test, use the owner login.

```sql
update organization set deleted_at = null where slug = 'ridgeline-freight'; -- the first part of its web address
```

Backups in `~/palouse-backups` still hold erased data. Delete the ones made before the erase, unless you need them.

## Security incidents

The Palouse Support Team responds within 24 hours of hearing about one. Customers read this on the Security page in Palouse, so change both together.

1. Write down when it was reported, by whom and what they saw.
2. Stop it from getting worse. `fly scale count 0 -a palouse-test` takes the site offline without losing data.
3. Take a backup before changing anything, so the evidence is kept.
4. Work out who was affected, using `security_event`, the activity log and `fly logs`.
5. Tell the customers it affects what happened, what we did and what they should do.
6. Fix the cause, and add a test that would have caught it.

## Looking into a stolen account

`security_event` records sign-ins, password changes and refused requests, with the address they came from. Refused requests are saved up to 60 an hour for each person or network, and 500 an hour from people who aren't signed in, so a flood can't fill the database. The app log says when some were left out. Successful sign-ins and changes are always saved. Records are deleted after a year. The app can add to it but can't read or change it, so use the owner login:

```bash
fly ssh console -a palouse-test-db -C "psql -U palouse palouse -c 'select at, type, ok, email, user_id, ip, detail from security_event order by at desc limit 50'"
```

After 10 wrong passwords in 15 minutes, an account can't sign in until the 15 minutes are up. To let someone in sooner, run `truncate attempt`, which starts every count again.

To end all of one person's sessions, API tokens and connected agents, choose **Sign out everywhere** in the admin portal, or run `delete from session where user_id = '...'`, `delete from api_token where user_id = '...'` and `delete from agent_connection where user_id = '...'`. Changing `BETTER_AUTH_SECRET` signs everyone out, but see the next section first.

## Two-step sign-in

Admins and reviewers always need it, and an admin can require it for everyone in the organization settings. Until then the app shows a warning on every page. People can put it off once, for 7 days, and until it's on they can't change members, invitations or the organization, or disconnect GitHub. Those changes, and turning two-step sign-in off, need a sign-in or a code from the last 15 minutes. Turning it on doesn't ask for the password, so the person gets an email when it happens. Connecting GitHub only takes an admin.

Someone who loses their phone can sign in with a backup code, then choose **Use a different phone** on their account page. If they lost the codes too, another admin can reset them from the members page. When there's no other admin, or the person belongs to several organizations, check who's asking some other way than email, then choose **Reset two-step** in the admin portal. On test, use the owner login:

```sql
begin;
delete from two_factor where user_id = (select id from "user" where email = 'person@example.com');
delete from session where user_id = (select id from "user" where email = 'person@example.com');
update "user" set two_factor_enabled = false where email = 'person@example.com';
commit;
```

`BETTER_AUTH_SECRET` encrypts the authenticator secrets, so after changing it nobody's codes work. Run the same three statements without the `where` parts so that everyone sets it up again. It also encrypts the key that signs agents' tokens, so run `delete from jwks` too. Palouse makes a new key, and agents have to sign in again.

## Useful commands

```bash
fly logs -a palouse-test
fly ssh console -a palouse-test-db -C "psql -U palouse palouse"
```
