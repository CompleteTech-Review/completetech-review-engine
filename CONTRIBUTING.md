# Contributing to CompleteTech Review

This guide gets a new engineer from a clean machine to a running review stack. The
target is under 30 minutes, including downloads.

## 1. Prerequisites

| Tool           | Version             | Check                    |
| -------------- | ------------------- | ------------------------ |
| Node.js        | 24.x (see `.nvmrc`) | `node --version`         |
| pnpm           | 10.x                | `pnpm --version`         |
| Docker Desktop | with Compose v2     | `docker compose version` |
| Git            | any recent          | `git --version`          |

On Windows, run the commands from Git Bash or WSL; the repository uses LF line
endings and Bash scripts.

## 2. Quickstart

```bash
git clone git@github.com:CompleteTech-Review/completetech-review-engine.git
cd completetech-review-engine

pnpm install
cp .env.example .env

pnpm seed          # starts Postgres, Temporal, Temporal UI and S3, migrates the database,
                   # loads the synthetic billing fixtures and seeds the bucket
pnpm dev           # API :3000, web :3001, worker
```

Verify the services at any time:

```bash
pnpm seed:check
```

The first `pnpm seed` downloads four images and usually takes 2–5 minutes on a
reasonable connection. If your machine already has the images, it takes seconds.

## 3. Local services

| Service             | Address                 | Credentials                            |
| ------------------- | ----------------------- | -------------------------------------- |
| Postgres            | `localhost:5432`        | `ctr` / `ctr`, database `ctr`          |
| Temporal gRPC       | `localhost:7233`        | none                                   |
| Temporal UI         | <http://localhost:8080> | none                                   |
| S3/SQS (LocalStack) | <http://localhost:4566> | `test` / `test`, bucket `ctr-evidence` |
| API                 | <http://localhost:3000> | none                                   |
| Web                 | <http://localhost:3001> | none                                   |

The LocalStack credentials are the documented local defaults. They are not secrets
and must never be reused outside the local stack.

### Lifecycle

```bash
pnpm dev:infra          # start the containers without seeding
pnpm dev:infra:down     # stop them, keep data
pnpm dev:infra:reset    # stop them and delete the volumes
pnpm seed               # start + wait + create the bucket
pnpm seed:check         # verify Postgres, S3 and Temporal UI
```

## 4. Repository map

| Path               | Purpose                                               |
| ------------------ | ----------------------------------------------------- |
| `apps/api`         | Fastify HTTP service: webhooks, dashboard API, health |
| `apps/worker`      | Temporal worker and workflows                         |
| `apps/web`         | Next.js dashboard                                     |
| `packages/core`    | Domain types, evidence policy, fingerprints           |
| `packages/config`  | Validated configuration and secret redaction          |
| `planning/`        | Approved manifest, taxonomy, requirements, coverage   |
| `docs/governance/` | Charter, glossary, register, DoR and DoD              |
| `docs/adr/`        | Architecture decisions                                |
| `infra/local/`     | Local-only infrastructure configuration               |

Applications may import packages, never each other. `packages/core` is
infrastructure-free. `pnpm boundaries` enforces both rules.

## 5. Everyday commands

```bash
pnpm build          # build every package and app
pnpm test           # unit tests
pnpm lint           # ESLint
pnpm typecheck      # TypeScript, no emit
pnpm boundaries     # dependency-cruiser
pnpm format         # write Prettier formatting
pnpm format:check   # verify formatting
pnpm planning:validate  # validate planning/manifest.yaml
pnpm planning:test      # test the manifest validator
pnpm review:mock        # run the mock review fixture and write a dry-run payload
DATABASE_URL=postgres://ctr:ctr@localhost:5432/ctr pnpm db:fixtures --target development  # reload billing fixtures (idempotent)
pnpm verify         # the full CI gate
```

`planning:validate` and `planning:test` invoke `python3`, which native Windows
shells do not provide (PowerShell and cmd fail with "python3: command not
found"). Run them from Git Bash or WSL, or use the Windows launcher instead:
`py -3 scripts/ctr_plan.py validate` (or substitute `python` for `python3`
when `python` is on your PATH).

Run `pnpm verify` before opening a pull request. It runs format, lint, typecheck,
tests, build and boundaries in the same order as CI.

CI checks the whole tree with Prettier's content cache inside the existing
`.turbo/cache` archive. It can reuse a passing result when the file contents,
resolved options, Node version and Prettier version match. A missing cache
triggers a full check. If you add a formatting plugin, invalidate the cache
when the plugin changes. Local `pnpm format:check` stays uncached.

`pnpm test` and `pnpm typecheck` each limit Turbo to two concurrent package tasks,
including dependency builds. Test runners can create multiple Vitest workers and
owned parser or fixture children; typecheck tasks run separate compiler processes.
Bounding outer scheduling avoids starting every package's work at once. Package
commands, compiler flags, file-worker settings, assertions, optional integration
flags and test/owned-worker deadlines are unchanged. These are scheduling limits,
not guarantees of CPU or memory capacity or diagnoses of historical failures. The
normal Turbo failure policy still stops the run on failure.

TypeScript builds ignore top-level test cases and Vitest configuration when
computing their cache keys. Changes to shared helpers under `test/support` still
invalidate dependent tasks in packages that share fixtures, including `@ctr/db`
and `@ctr/queue`. The Next.js build keeps its full set of inputs. Lint, typecheck
and test tasks still see test edits.

`pnpm test` also checks that Turbo forwards the database test inputs in strict
environment mode. Set `DB_TESTS_REQUIRED=1` to require the database suites; a missing
`DATABASE_URL` then fails instead of skipping them. `CTR_FIXTURE_TESTS=1` enables
the owned disposable PostgreSQL suites independently, and `CTR_TEST_PG_BINDIR`
selects their PostgreSQL binary directory. These three inputs are declared on
`@ctr/db#test` and participate in its cache key; changing them cannot reuse a test
result from a different database-test mode. Tests remain optional when those flags
are unset.

## 6. Configuration

Configuration is validated at process start by `@ctr/config`. Copy `.env.example` to
`.env`; never commit a populated `.env`. Secrets are redacted from diagnostics.

| Variable           | Purpose                | Local default                           |
| ------------------ | ---------------------- | --------------------------------------- |
| `DATABASE_URL`     | Postgres connection    | `postgres://ctr:ctr@localhost:5432/ctr` |
| `TEMPORAL_ADDRESS` | Temporal gRPC endpoint | `localhost:7233`                        |
| `S3_ENDPOINT`      | S3-compatible endpoint | `http://localhost:4566`                 |
| `S3_BUCKET`        | Evidence bucket        | `ctr-evidence`                          |
| `TRUST_PROXY`      | Trust `X-Forwarded-*`  | `false`                                 |
| `BILLING_MODE`     | Billing channel        | `disabled`                              |

## 7. Troubleshooting

**A port is already in use.** Stop the conflicting process or change the host port
in `docker-compose.yml` and the matching value in `.env`.

**Docker cannot create the network.** The stack uses `10.89.77.0/24` by default.
If that subnet collides with a VPN or another stack, choose a free `/24`:

```bash
CTR_LOCAL_SUBNET=10.89.78.0/24 pnpm seed
```

**Temporal UI is not ready.** The server initializes its schema on first start; wait
up to a minute. `docker compose logs temporal` shows progress.

**The S3 bucket is missing.** Run `pnpm seed` again; bucket creation is idempotent.
Check `docker compose logs localstack`.

**Tests fail after pulling.** Run `pnpm install --frozen-lockfile`; the lockfile is
authoritative.

**Docker is not running.** Start Docker Desktop and confirm `docker compose version`
succeeds before running `pnpm seed`.

## 8. Pull requests

1. Pick an issue that meets the [Definition of Ready](docs/governance/definition-of-ready.md).
2. Create a branch from `main`; keep the change scoped to one reviewable PR.
3. Add tests and documentation. A bug fix includes a test that failed before it.
4. Run `pnpm verify` and scan the diff for secrets.
5. Open the PR with `Closes #N`, the `ctr-key`, acceptance evidence and a rollback
   note. The template mirrors the [Definition of Done](docs/governance/definition-of-done.md).
6. Address review findings; do not bypass checks or weaken tests.

Versioning and release notes follow [docs/releases.md](docs/releases.md): add a
changeset for behaviour-changing work; the Changesets workflow generates the
version pull request when the release bot is configured.
