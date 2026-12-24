![Royal blue microchip icon with pins on every side and a gold square core](docs/images/banner.png)

# completetech-review

CompleteTech Review: multi-agent GitHub code review (program repository).

The product is a TypeScript monorepo. The API receives GitHub webhooks, the worker
runs durable review workflows, and the web app is the operator and customer
dashboard. Shared domain rules live in `packages/`.

Read the [recreated Product Spec v1.2](docs/spec/product-spec-v1.2-reconstructed.md)
for product requirements and acceptance criteria. The [figure index](docs/figures/README.md)
links to editable diagrams and their SVG and PNG exports.

## Layout

| Path              | Purpose                                                         |
| ----------------- | --------------------------------------------------------------- |
| `apps/api`        | Fastify HTTP service: webhooks, dashboard API, health endpoints |
| `apps/worker`     | Temporal worker: durable review workflows and activities        |
| `apps/web`        | Next.js dashboard shell                                         |
| `packages/core`   | Infrastructure-free domain model, policies and fingerprints     |
| `packages/config` | Validated runtime configuration and secret redaction            |
| `planning/`       | Approved manifest, taxonomy, requirements and coverage          |
| `docs/`           | Architecture, governance and decision records                   |

## Prerequisites

- Node.js 24 (see `.nvmrc` and `.node-version`)
- pnpm 10 (`corepack enable` or install pnpm directly)
- Docker, for the local Postgres, Temporal and object-storage stack

## Commands

```bash
pnpm install
pnpm dev            # runs the workspace dev tasks through Turborepo
pnpm build          # builds every package and app
pnpm test           # unit tests
pnpm lint           # ESLint
pnpm typecheck      # TypeScript, no emit
pnpm boundaries     # dependency-cruiser package-boundary rules
pnpm format:check   # Prettier check
pnpm review:mock    # run the mock review fixture and write a dry-run payload
pnpm verify         # everything CI runs
```

## Local development

```bash
pnpm install
cp .env.example .env
pnpm seed          # Postgres, Temporal, Temporal UI and S3 via Docker Compose
pnpm dev           # API :3000, web :3001, worker
pnpm seed:check    # verify the local services
```

The full quickstart, service table and troubleshooting live in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Package boundaries

Applications may depend on packages, never on each other. Packages may not depend
on applications. `packages/core` is infrastructure-free. The rules are enforced by
`dependency-cruiser` in CI; see `.dependency-cruiser.cjs`.

## Configuration

Copy `.env.example` to `.env` for local development. Configuration is validated at
process start by `@ctr/config`; secrets are redacted from diagnostic output. Never
commit a populated `.env` file.

## Contributing

Work is tracked in GitHub issues and lands through pull requests. New work starts in
the Triage Inbox and must meet the
[Definition of Ready](docs/governance/definition-of-ready.md) before it is labelled
`status:ready`. Every change follows the
[Definition of Done](docs/governance/definition-of-done.md). The
[charter](docs/governance/01-charter.md),
[glossary](docs/governance/02-glossary.md) and
[register](docs/governance/03-register.md) are the program's sources of truth.
Decisions that change product behaviour, cost or a security boundary need an
[ADR](docs/adr/README.md).
