# syntax=docker/dockerfile:1.7

FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
WORKDIR /repo

FROM base AS build
COPY patches patches
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/evidence/package.json packages/evidence/package.json
COPY packages/review/package.json packages/review/package.json
COPY packages/observability/package.json packages/observability/package.json
COPY packages/queue/package.json packages/queue/package.json
COPY packages/github-app/package.json packages/github-app/package.json
COPY packages/planner/package.json packages/planner/package.json
RUN pnpm install --frozen-lockfile --filter @ctr/web... --filter @ctr/core
COPY apps/web apps/web
COPY packages/core packages/core
COPY packages/config packages/config
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @ctr/core build && pnpm --filter @ctr/config build && pnpm --filter @ctr/web build
# Production-only copy of @ctr/config (dist plus its zod dependency) for the startup
# guard. The standalone output bundles @ctr/config into the server, so it is not there.
RUN pnpm --filter @ctr/config deploy --prod --legacy /deploy/config

FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
ENV NODE_ENV=production
ENV PORT=3001
ENV HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/scripts/startup-guard.mjs ./apps/web/scripts/startup-guard.mjs
COPY --from=build --chown=node:node /deploy/config ./node_modules/@ctr/config
USER node
EXPOSE 3001
# The guard runs before server.js and exits non-zero on an invalid BILLING_MODE, so the
# container never listens. It is the same preload the local dev and start scripts use.
CMD ["node", "--import", "./apps/web/scripts/startup-guard.mjs", "apps/web/server.js"]
