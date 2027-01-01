# On-demand mock capture proof

This runbook covers the standalone runner for the owned snapshot-admission loopback
capture integration (`apps/worker/test/snapshot-admission.integration.test.ts`). It
executes that single Vitest integration suite without running the full CI pipeline.

## Local invocation

Prerequisites:

- Node.js 24.x (see `.node-version`) and pnpm 10.33.0
- Local PostgreSQL 16 fixture binaries (`initdb`, `postgres`), the `btree_gist`
  extension (`btree_gist.control`), and `setpriv` (from `util-linux`)

Install dependencies, build `@ctr/worker` upstream dependencies, and run the proof:

```bash
pnpm install --frozen-lockfile --filter completetech-review --filter @ctr/worker...
pnpm exec turbo run build --filter=@ctr/worker^...
CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin node scripts/mock-capture-proof.mjs
```

Set `CTR_TEST_PG_BINDIR` to your PostgreSQL 16 binary directory if it differs from
`/usr/lib/postgresql/16/bin`. The runner forces `CTR_FIXTURE_TESTS=1` regardless of
the caller's environment, runs Vitest with `--maxWorkers=1 --reporter=json`, omits
ambient service secrets from the child environment, and prints a JSON summary. It
exits non-zero if the child process fails, the JSON report is absent or malformed,
any suite or assertion is skipped/failed/pending/todo, or the loopback capture test
case is missing.

To run the runner's offline unit tests (synthetic reports and stub child processes):

```bash
node --test --test-concurrency=1 scripts/mock-capture-proof.test.mjs
```

## Manual GitHub workflow

`.github/workflows/mock-capture-proof.yml` is `workflow_dispatch`-only, requests
only `contents: read`, uses no service secrets, and leaves automatic CI unchanged.
It uses the same pinned setup actions and PostgreSQL 16 fixture prerequisites as
the `database-operators` job in `.github/workflows/ci.yml`.

## What the fixture proves

The loopback integration (`acquires over loopback, commits checked tenant state and
executes/replays real evidence`) exercises the real HTTP capture client against a
local loopback server, checked tenant PostgreSQL admission with row-level security,
and mock worker execution/replay against persisted evidence. It also runs the
companion admitted file analysis case in the same integration file.

## What remains outside this proof

This fixture uses a synthetic loopback GitHub endpoint and a disposable local
PostgreSQL cluster. It does not prove a live registered GitHub App, production
installation lifecycle, webhook ingress from GitHub.com, or an end-to-end run on
a live sandbox pull request.
