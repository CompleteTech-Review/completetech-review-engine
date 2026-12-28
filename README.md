<!-- showcase:banner:start -->
<p align="center">
  <img src="docs/images/banner.png" alt="completetech-review-engine by CompleteTech LLC" width="100%">
</p>
<!-- showcase:banner:end -->

<!-- showcase:nav:start -->
**CompleteTech Review** · [All repositories](https://github.com/CompleteTech-Review) · [Docs](docs/) · [Contributing](CONTRIBUTING.md) · [Security](https://github.com/CompleteTech-LLC/.github/blob/main/SECURITY.md)
<!-- showcase:nav:end -->

<div align="center">

# CompleteTech Review Engine

<!-- showcase:badges:start -->
![Node 24+](https://img.shields.io/badge/node-24%2B-1E3A8A?logo=nodedotjs&logoColor=white)
![Type Infrastructure](https://img.shields.io/badge/type-Infrastructure-005ADD)
![License MIT](https://img.shields.io/badge/license-MIT-64748B)
[![CI](https://github.com/CompleteTech-Review/completetech-review-engine/actions/workflows/ci.yml/badge.svg)](https://github.com/CompleteTech-Review/completetech-review-engine/actions/workflows/ci.yml)
<!-- showcase:badges:end -->

<!-- showcase:tagline:start -->
<!-- showcase:tagline:generated sha256=981e5e0f3719d48b3b35c802c7a53f9526bd60547059294274a9be3ead1968fe -->
**Coordinate multi-agent code reviews of GitHub pull requests, with durable workflows and a web dashboard.**
<!-- showcase:tagline:end -->

</div>

---

## About

CompleteTech Review: multi-agent GitHub code review (program repository).

The product is a TypeScript monorepo. The API receives GitHub webhooks, the worker
runs durable review workflows, and the web app is the operator and customer
dashboard. Shared domain rules live in `packages/`.

Read the [recreated Product Spec v1.2](docs/spec/product-spec-v1.2-reconstructed.md)
for product requirements and acceptance criteria. The [figure index](docs/figures/README.md)
links to editable diagrams and their SVG and PNG exports.

### Layout

| Path              | Purpose                                                         |
| ----------------- | --------------------------------------------------------------- |
| `apps/api`        | Fastify HTTP service: webhooks, dashboard API, health endpoints |
| `apps/worker`     | Temporal worker: durable review workflows and activities        |
| `apps/web`        | Next.js dashboard shell                                         |
| `packages/core`   | Infrastructure-free domain model, policies and fingerprints     |
| `packages/config` | Validated runtime configuration and secret redaction            |
| `planning/`       | Approved manifest, taxonomy, requirements and coverage          |
| `docs/`           | Architecture, governance and decision records                   |

## Install

- Node.js 24 (see `.nvmrc` and `.node-version`)
- pnpm 10 (`corepack enable` or install pnpm directly)
- Docker, for the local Postgres, Temporal and object-storage stack

## Quick Start

```bash
pnpm install
cp .env.example .env
pnpm seed          # Postgres, Temporal, Temporal UI and S3 via Docker Compose
pnpm dev           # API :3000, web :3001, worker
pnpm seed:check    # verify the local services
```

The full quickstart, service table and troubleshooting live in
[CONTRIBUTING.md](CONTRIBUTING.md).

## Usage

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

## Configuration

Copy `.env.example` to `.env` for local development. Configuration is validated at
process start by `@ctr/config`; secrets are redacted from diagnostic output. Never
commit a populated `.env` file.

## Development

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

## Notes

### Package boundaries

Applications may depend on packages, never on each other. Packages may not depend
on applications. `packages/core` is infrastructure-free. The rules are enforced by
`dependency-cruiser` in CI; see `.dependency-cruiser.cjs`.

## License

Code and documentation are licensed under the MIT License; see [`LICENSE`](LICENSE).
CompleteTech LLC names and logos are reserved. Bundled third-party material keeps its own license.

<!-- showcase:credit:start -->
<!-- generated-by: github-showcase-skill v=1.0.0 std=ct-std-v1 -->
<p align="center"><sub>README styled with <a href="https://github.com/CompleteTech-Skills/github-showcase-skill">github-showcase-skill</a> by CompleteTech LLC · <a href="https://github.com/CompleteTech-Skills/github-showcase-skill#quick-start">Get the skill</a></sub></p>
<!-- showcase:credit:end -->

<!-- showcase:footer:start -->
<p align="center">
  <a href="https://www.complete.tech">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/CompleteTech-Skills/github-showcase-skill/main/assets/brand/logo-dark.png">
      <img src="https://raw.githubusercontent.com/CompleteTech-Skills/github-showcase-skill/main/assets/brand/logo.png" alt="CompleteTech LLC" width="200">
    </picture>
  </a>
  <br>
  Built by <a href="https://www.complete.tech">CompleteTech LLC</a> · Innovation at Every Integration
</p>
<!-- showcase:footer:end -->
