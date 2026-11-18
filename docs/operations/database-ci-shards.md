# Required database CI shards

The `Database migrations` required check is a fail-closed aggregate of five jobs:
`database-work`, `database-work-2`, `database-operators`, `planner-operator`, and
`database-owned`. Every prerequisite must report `success`; failure, cancellation,
skipping, an absent result, an empty result, or an unexpected result fails the
aggregate. Workflow cancellation may cancel the aggregate itself; that result is
also not success. Required check names and protected branch rules are unchanged.

The two explicit execution jobs run the complete pinned Vitest file suite with
`--maxWorkers=2 --shard=1/2` and `--maxWorkers=2 --shard=2/2`. Each job has its own
PostgreSQL 16 service, identical setup, and the original ten-minute deadline.
There is no matrix or cross-job shared cluster. Setup installs disposable fixture
PostgreSQL binaries, provisions `btree_gist` in `public` before global preflight,
checks the migration inventory, and builds test dependencies.

Shard 1 also retains the ordered catalog check, idempotency audit, migration CLI,
and both billing fixture loads. The first load must insert a positive number of
rows; the second must report zero inserted rows. Shard 2 ends after its suite.
Normal implicit step success scheduling applies: a failed step stops later smoke
steps and fails its job. No gating step is conditional or tolerant.

The service suites preserve `DATABASE_URL` and `DB_TESTS_REQUIRED=1`, with
`CTR_FIXTURE_TESTS` absent. File completeness does not imply that optional assertion
modes ran. In particular, `workflow-handoff.integration.test.ts` enables its owned
fixture assertions with `CTR_FIXTURE_TESTS=1`. The separate, unchanged
`database-owned` prerequisite runs all seven verification phases, including the
full unsharded suite, with both required flags and owned cluster disposal. Its
original twenty-minute job deadline and exact failure-evidence archive remain.

Run the offline selection and dispatch regression from the repository root after
the frozen dependency install:

```bash
node --test scripts/database-shards.test.mjs
python3 scripts/check_required_checks.py
python3 -m unittest discover -s scripts/tests -p test_database_job_partition.py -v
python3 -m unittest discover -s scripts/tests -p test_ruleset_scripts.py -v
```

The Node regression requires Vitest 5.1.0, resolves the actual database config,
and only globs test specifications. It does not start, collect, import, or run the
repository database tests or their global setup. An independent recursive source
scan verifies discovery completeness without a hand-maintained file manifest.
The actual default sequencer must select nonempty, unique, complementary shards.
A separate private temporary package runs real Vitest CLI shards against passing
synthetic assertions, including nested paths and whitespace in filenames. Markers
prove each file executes exactly once in the expected shard. A deliberately
failing synthetic assertion must retain a nonzero exit. Children use an environment
allowlist, exclude database/integration/provider inputs, and disable env-file
loading; only the owned temporary directory is removed afterward.

These are source selection and synthetic scheduling results. They do not qualify
repository PostgreSQL assertions, optional assertion modes, hosted wall time, or
production behavior. `vitest list --shard` alone is insufficient in pinned 5.1.0:
listing bypasses runtime execution sharding. Obtain actual hosted success of both
shards, every aggregate prerequisite, and all exact-head required contexts, plus
the required final-head independent reviews and protected merge with green main,
before closing the issue. Hash-based file counts do not guarantee equal runtime;
the general verification job may still determine total CI duration.

The guard uses committed reviewed setup/command/service expectations and rejects
extra keys as well as omissions and changed values, including inherited workflow
environment or defaults changes. Update the contract and its regression evidence
together for an intentional future workflow change. To roll back the split,
revert the workflow, guard contract, and proof tests together. Preserve all smoke
gates, the owned gate, deadlines, and required branch checks.
