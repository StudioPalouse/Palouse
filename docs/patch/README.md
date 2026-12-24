# Patch API notes for the adapter

Drafted from the Patch source (`src/server/api.ts`, `src/shared/domain.ts`), December 2026. Not yet tested against a running Patch. The adapter is part of core.

It has two jobs: read Patch's systems, so they aren't kept twice, and show Palouse's apps in Patch.

## Systems, from Patch to Palouse

- `GET /systems` gives the list. Palouse keeps the name and stores the Patch id in `external_refs.patch`. Vendor, owner, contract and support details stay in Patch.
- The first sync matches names to systems already in Palouse, ignoring case, spaces and punctuation. An admin confirms anything that doesn't match exactly.
- When Patch is connected, systems are renamed in Patch.

## Access

- Base URL: `https://patch.palouse.ai/api/v1`, or the address of a self-hosted Patch.
- Auth: bearer API token (prefix `patch_`) with `write` scope. New Patch tokens are read-only by default. A token acts with the permissions of the person who made it.
- Responses wrap results as `{ "data": ... }`.

## Mapping

A Palouse app becomes a Patch **artifact**. Patch has no field yet for the systems an app depends on, and needs one before a system's page can list them.

| Patch field | From Palouse |
|---|---|
| `systemId` (required) | The Patch system for the builder tool. An admin maps each builder once |
| `name` | App name |
| `type` | `app` |
| `description` | App description |
| `externalUrl` | Link to the app in Palouse |
| `externalId` | Palouse app id, used to match on later syncs |
| `environment` | `production` when there is a deployed URL, otherwise `development` |
| `status` | `active` when approved, `draft` before that, `retired` when retired |
| `ownerId` | Patch person with the same email, if there is one |

## Routes

| Action | Route |
|---|---|
| List systems, to map builders | `GET /systems` |
| Find people | `GET /people` |
| Find an existing artifact | `GET /artifacts?q=<app id>` (search covers `externalId`) |
| Create | `POST /artifacts` |
| Update | `PUT /artifacts/:id`. Replaces the record, so read it first and keep fields Palouse does not own |

## Things to handle

- Artifacts created by someone who is neither an admin nor an owner of that system start as `pending` in Patch and wait for review.
- Patch can switch artifacts off per organization. Its API then answers 404.
- Patch has no field for findings or risk tier. The adapter sends only the link and status for now.
