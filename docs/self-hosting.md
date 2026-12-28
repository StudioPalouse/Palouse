# Running your own Palouse

Start with the [quickstart](../README.md#quickstart). Run everything here in the `palouse` folder.

Settings are in `.env`. After changing it, run `docker compose up -d`. `docker compose restart` keeps the old settings.

## Updating

Back up first, then:

```bash
git pull
docker compose up -d --build
```

Without `--build`, the old version keeps running. The database is updated before the new version starts. If that fails, the new version doesn't start, and `docker compose logs migrate` says why.

## Backups

```bash
umask 077
docker compose exec -T db pg_dump -U palouse palouse > palouse-backup.sql
```

A complete file ends with `PostgreSQL database dump complete`. Keep it with a copy of `.env`, because two-step sign-in only works with the `BETTER_AUTH_SECRET` it was set up with. Both hold private data, so store them somewhere safe and off this server.

## Restoring, or moving to another server

On a server that has never run Palouse, clone the repo, put your `.env` in the folder, then:

```bash
docker compose up -d --wait db
docker compose exec db psql -U palouse palouse -c 'create role palouse_app; create role palouse_staff'
docker compose exec -T db psql -v ON_ERROR_STOP=1 -qU palouse palouse < palouse-backup.sql
docker compose up -d
```

If the second or third command shows an error, stop there. Don't start Palouse on half a backup.

## Connecting assistants and coding agents

People connect their own from their account page, once the Systems module is on. Agents only sign in over `https`, or on the computer that Palouse runs on. An agent in the cloud also has to be able to reach your server.

Your reverse proxy has to pass on `/mcp` and `/.well-known/` as well as `/api/`. Passing on everything is simplest. If an agent says it can't sign in, open `https://<your address>/.well-known/oauth-protected-resource/mcp`. It should show your own address.

## Website icons

Palouse fetches the icon of each website your systems and vendors link to. On a server with no internet access, set `PALOUSE_SITE_ICONS=false`. Uploaded logos still work.

## Finding systems in Microsoft Entra

Optional. Make an app at Microsoft as described under [Microsoft Entra](operations.md#microsoft-entra), put its id and secret in `.env`, and run `docker compose up -d`. Admins then see it on the Import and export page.

## Changing a password

`setup.sh` makes these before the first start, so you only need this if one leaked, or if you started Palouse before `setup.sh` existed. Back up first. `openssl rand -hex 32` makes a good value.

**`APP_DB_PASSWORD`:** change it in `.env`, then run `docker compose up -d`.

**`POSTGRES_PASSWORD`:** change it in the database too, before you run `docker compose up -d`:

```bash
docker compose exec db psql -U palouse palouse -c "alter role palouse password 'THE NEW ONE'"
```

**`BETTER_AUTH_SECRET`:** it encrypts two-step sign-in, so after a change nobody's codes work, including yours. Change it in `.env`, then clear two-step sign-in. Everyone is signed out, and sets it up again the next time they sign in with their password. The key that signs agents' tokens goes too, so connected agents have to sign in again:

```bash
docker compose exec db psql -U palouse palouse -1 -c 'delete from two_factor; delete from session; delete from jwks; update "user" set two_factor_enabled = false'
docker compose up -d
```

Until someone sets it up again, their password alone gets them in. Do this while nobody else can reach Palouse, or ask people to sign in straight away.
