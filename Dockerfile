# syntax=docker/dockerfile:1
# One image for the hosted version and self-hosted installs.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
RUN npm install -g pnpm@12.25.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/ingest/package.json packages/ingest/
COPY packages/keys/package.json packages/keys/
COPY packages/policy/package.json packages/policy/
COPY packages/review/package.json packages/review/
COPY packages/safe-fetch/package.json packages/safe-fetch/
COPY packages/sarif/package.json packages/sarif/
COPY packages/schemas/package.json packages/schemas/
COPY packages/ui/package.json packages/ui/
COPY packages/url-check/package.json packages/url-check/
COPY scanner/package.json scanner/

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod --filter "@palouse/server..."

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=deps /app ./
COPY apps/server/src apps/server/src
COPY packages/core/src packages/core/src
COPY packages/db/src packages/db/src
COPY packages/db/drizzle packages/db/drizzle
COPY packages/ingest/src packages/ingest/src
COPY packages/keys/src packages/keys/src
COPY packages/policy/src packages/policy/src
COPY packages/review/src packages/review/src
COPY packages/safe-fetch/src packages/safe-fetch/src
COPY packages/sarif/src packages/sarif/src
COPY packages/schemas/src packages/schemas/src
COPY packages/url-check/src packages/url-check/src
COPY design/tokens.json design/tokens.json
COPY --from=build /app/apps/web/dist apps/web/dist
# Only the admin portal serves this. See deploy/fly/admin.toml.
COPY --from=build /app/apps/web/dist-admin apps/web/dist-admin
# Shared with the scanner container when self-hosted.
# Uploaded code waits in the other one, which the scanner can't see.
RUN mkdir -p /jobs/in /jobs/out /uploads && chown -R node:node /jobs /uploads
USER node
EXPOSE 8080
# Node runs the TypeScript directly, so there's no compile step.
CMD ["node", "apps/server/src/index.ts"]
