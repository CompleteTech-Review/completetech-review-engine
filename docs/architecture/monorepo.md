# Monorepo layout and boundaries

## Why a monorepo

The API, worker and dashboard share a domain vocabulary (findings, evidence
levels, review states) and a configuration contract. Keeping them in one
repository lets a contract change land in the same commit as its call sites, and
lets CI prove the whole system still builds.

## Applications

| App           | Runtime           | Responsibility                                                 |
| ------------- | ----------------- | -------------------------------------------------------------- |
| `apps/api`    | Node.js, Fastify  | GitHub webhooks, dashboard API, health and readiness endpoints |
| `apps/worker` | Node.js, Temporal | Durable review workflows and activities                        |
| `apps/web`    | Next.js           | Dashboard shell and operator surfaces                          |

Applications are deployables. They may import packages, but never another
application. Cross-application behaviour is expressed as a package contract or an
API call.

## Packages

| Package             | Responsibility                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| `packages/core`     | Domain types, blocking policy, fingerprints, review states                                     |
| `packages/config`   | Runtime configuration schema, validation and secret redaction                                  |
| `packages/review`   | Mock agent run, evidence/decision model and publisher dry-run                                  |
| `packages/db`       | Postgres connection contract, migrations and tenancy schema                                    |
| `packages/evidence` | Bounded encrypted SARIF ingestion, immutable object verification and signed operator downloads |

`packages/core` is deliberately pure: no database, network, filesystem or model
provider. That keeps the rules testable and reusable by the publisher, the
dashboard and the evaluation harness.

## Enforcement

`pnpm boundaries` runs dependency-cruiser with these rules:

- no circular dependencies;
- no app-to-app imports;
- no package-to-app imports;
- `packages/core` cannot depend on infrastructure packages;
- cross-package imports must be declared in `package.json`.

CI runs the same command, so a violating import cannot merge.

## Adding a package

1. Create `packages/<name>` with `package.json`, `tsconfig.json`,
   `tsconfig.build.json` and a `test/` directory.
2. Use the `@ctr/` scope and `workspace:*` for internal dependencies.
3. Add the package to the table above and to any relevant boundary rule.
4. Run `pnpm install`, then `pnpm verify`.
