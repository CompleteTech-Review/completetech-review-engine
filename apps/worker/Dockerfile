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
RUN pnpm install --frozen-lockfile --filter @ctr/worker...
COPY apps/worker apps/worker
COPY packages/core packages/core
COPY packages/config packages/config
COPY packages/db packages/db
COPY packages/evidence packages/evidence
COPY packages/queue packages/queue
COPY packages/review packages/review
COPY packages/observability packages/observability
COPY packages/github-app packages/github-app
COPY packages/planner packages/planner
RUN pnpm --filter @ctr/core build \
    && pnpm --filter @ctr/config build \
    && pnpm --filter @ctr/queue build \
    && pnpm --filter @ctr/db build \
    && pnpm --filter @ctr/evidence build \
    && pnpm --filter @ctr/observability build \
    && pnpm --filter @ctr/review build \
    && pnpm --filter @ctr/github-app build \
    && pnpm --filter @ctr/planner build \
    && pnpm --filter @ctr/worker build \
    && pnpm --filter @ctr/worker deploy --prod --legacy /app

FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app ./
USER node
CMD ["node", "dist/worker.js"]
