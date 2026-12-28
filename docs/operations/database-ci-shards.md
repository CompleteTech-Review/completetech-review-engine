# Required database CI shards

The `Database migrations` required check is a fail-closed aggregate of five jobs:
`database-work`, `database-work-2`, `database-operators`,
`database-owned`, and `database-owned-2`. Every prerequisite must report `success`;
failure, cancellation, skipping, an absent result, an empty result, or an unexpected
result fails the aggregate. Workflow cancellation may cancel the aggregate itself;
that result is also not success. Required check names and protected branch rules
are unchanged.

### Operator integrations

The planner and database operators share one checkout, frozen install, PostgreSQL
16 binary check and build. The worker depends on the planner, so the worker
dependency build covers the planner dependencies as well. Each suite still
owns its disposable cluster. The planner HTTP test waits for a real rate limit
to expire, then runs the installation contract in the same group. The other
group runs the worker and registry tests in sequence. Bash waits for
both groups and fails the job if either fails. The planner queue test runs
after the worker tests so two Vitest processes never share the worker package.
Both planner reports must still prove exactly one pass with no skips.

Compare the combined job with the previous pair on hosted runners. Check
overall required-check time as well as runner minutes. If contention delays
the required check, revert the workflow and its aggregate guard and tests
together. CI cancels superseded pull request runs and groups each main push
separately so even pending pushes are retained.

### Service shards

The service jobs (`database-work` and `database-work-2`) run
`vitest.service.config.ts` with `--maxWorkers=2 --shard=1/2` and
`--maxWorkers=2 --shard=2/2`. The required owned shards run the full database
suite. The service config excludes 103 files covered there. These include
55 isolated suites and 39 unit and diagnostic suites that exercise pure
functions, mocks or synthetic subprocesses without using the service.
Eight more suites enable their tests only in the owned fixture environment.
The idempotency audit runs in a separate service step.
The shard proof checks the presence of each exclusion in the full owned
partition and checks that the nine shared suites remain in both configurations.
New files enter both configurations by default.
Keep any other suite that reads the service database in both, even if some of its
tests also start their own clusters. The audit exclusion relies on the unconditional
standalone service step using the same database environment. The workflow guard pins
that step and the shard proof pins its package script chain. Before adding an
exclusion, confirm the same cases run on the owned shards and update the independently reviewed list
in `scripts/database-shards.test.mjs` alongside the service config.

### Core CI selection

Only the core job's unit test step sets `CTR_DB_CORE_PARTITION=1`. It leaves 35
unconditional database test files to the required owned shards. Both jobs used
to execute the same 341 cases in those files. This selection is independent of
the service split. Mixed suites and tests with distinct database-flag behavior
stay in core. Local `pnpm test` and `verify:owned` keep their full defaults.

The flag participates in the database Turbo task's cache key. Database
verification flags or a configured database URL disable the narrower selection.
The shard guard compares real discovery with a separate list and repeats
PostgreSQL discovery with the flag set to catch accidental propagation.
New files remain in core and owned by default. If a delegated test gains an
environment-specific branch, restore its core coverage by removing its entry
from the core lists in the Vitest config and the shard guard. To roll back
the entire optimization, revert this change including the workflow and its
exact-step guard.

All four database shards install the root tools and `@ctr/db` with its workspace
dependencies. The root provides Vitest for shard discovery and dependency-cruiser
for the boundary tests. These jobs keep the frozen lockfile and avoid archiving
the dependency cache at shutdown.

Each service job uses an independent PostgreSQL 16 service and a ten-minute deadline.
Setup verifies or installs disposable fixture PostgreSQL binaries (skipping
redundant `apt-get` when PostgreSQL 16, `btree_gist`, and `setpriv` are already
present while unconditionally exporting `CTR_TEST_PG_BINDIR`), provisions
`btree_gist` in `public` before global preflight, checks the migration inventory,
and builds test dependencies.

Service shard 1 (`database-work`) runs the shard-discovery proof once for both
configurations before running its suite. It then runs the ordered catalog check,
idempotency audit, migration CLI, and both billing fixture loads. The first load
must insert a positive number of rows; the second must report zero inserted rows.
Service shard 2 (`database-work-2`) ends after its suite. Normal implicit step
success scheduling applies: a failed step stops later smoke steps and fails its
job. No gating step is conditional or tolerant.

### Service shard timing

For #1481, the two service shards use the median file durations in
[`service-durations.json`](../../packages/db/service-durations.json).
The initial measurements come from the **Run migration tests** steps of
the two service jobs in CI runs 51618992977, 51619615015 and 51619921766.
Each uses the smaller service suite introduced by #1489. To refresh the table,
collect the reported
Vitest milliseconds for each relative test path across recent matching runs,
omit skipped files without timings and take each median. Keep the separate
idempotency audit out of the sample. The initial sample includes 129 observations
over 43 files. Weights for suites removed from the service jobs, including the
separately run idempotency audit, are omitted.
New and untimed files receive the original median file weight of 23 ms.

The billing fixture tests now run in three files so the two longest groups
can start on separate runners. Their initial weights divide the former
27,359 ms median in proportion to the number of full schema migrations.
Runtime uses eight, safety uses seven, and reference uses three including
its shared setup. These are estimates until the next hosted timing refresh.
The split retains all 28 cases and all 18 migrations.

The service sequencer assigns the longest files first, using path order to break
ties. It starts each shard with a file, then gives the next file to the shard
with less estimated work. The first shard carries an extra 22 worker-seconds
for about 11 seconds of serial verification and smoke steps at two workers.
Both jobs compute the same partition from the discovered files. The timing
table supplies weights only. The owned PostgreSQL suite uses its own duration
table and separate verification phases, described below.

The service suites preserve `DATABASE_URL` and `DB_TESTS_REQUIRED=1`, with
`CTR_FIXTURE_TESTS` absent. File completeness does not imply that optional assertion
modes ran. The workflow handoff integration suite runs on the owned shards
where `CTR_FIXTURE_TESTS=1`. The shared registry suite exercises its mock
cases on both configurations and its PostgreSQL cases on the owned shards.

The two explicit owned verification prerequisites (`database-owned` and
`database-owned-2`) execute `pnpm --filter @ctr/db verify:owned` against independent
disposable PostgreSQL 16 clusters with both `DB_TESTS_REQUIRED=1` and
`CTR_FIXTURE_TESTS=1`, bounded `--maxWorkers=2` workers (matching 2-vCPU hosted
`ubuntu-24.04` runners), `NODE_COMPILE_CACHE`, the PostgreSQL 16 binary guard, and
confirmed owned-cluster disposal.

- `database-owned` (`--shard 1/2`) executes all seven verification phases in order
  (`inventory`, `tests --maxWorkers=2 --shard=1/2`, `catalog`, `idempotency`,
  `migrations`, `fixtures-first`, and `fixtures-repeat`) and retains failure evidence
  under `owned-database-failure-<run_id>-<run_attempt>`.
- `database-owned-2` (`--shard 2/2`) executes `inventory` and `tests --maxWorkers=2 --shard=2/2`
  against its own owned disposable cluster and retains failure evidence under the
  distinct artifact name `owned-database-shard-2-failure-<run_id>-<run_attempt>`.
- Both owned jobs preserve the twenty-minute deadline and exact `if: ${{ failure() }}`
  failure-evidence archive contract (`retention-days: 1`, `if-no-files-found: warn`).
- Unsharded local `pnpm --filter @ctr/db verify:owned` (without `--shard`) remains
  unchanged and runs all seven phases with the complete unsharded suite.

### Disposable PostgreSQL lock capacity

Each supervised test server starts with `max_locks_per_transaction=256`.
The four concurrent migration inverse cases use isolated databases but share
the server's object lock table. Reversing a long migration prefix can hold
many locks until commit. The [PostgreSQL 16 lock settings](https://www.postgresql.org/docs/16/runtime-config-locks.html#GUC-MAX-LOCKS-PER-TRANSACTION)
describe how this startup value sizes the shared table.

This uses additional shared memory per disposable server. The service containers
and deployed databases keep their existing settings. The disposable cleanup
test checks the running server's value without starting another cluster.

### Owned shard timing

The owned suite has a separate [duration table](../../packages/db/owned-durations.json).
The service suite excludes most of those files and runs different fixture modes.
Before this change, Vitest divided the owned files by a hash of their paths.
In [run 51646372787](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/51646372787)
the two owned verification commands took 89.74 and 158.79 seconds. The first
runner also performs the serial checks listed above. Allow four seconds for
that work, based on the phase totals in that run and runs 51645636626,
51646209027 and 51644709247.

For two shards, order files by decreasing measured time and break ties by
repository path relative to the database package. Send each file to the
less loaded shard, starting with eight seconds of worker time on shard one
to account for the two workers. Each shard gets at least one file when
two or more exist. An unmeasured owned file gets a two-second estimate.
Other shard counts use Vitest's default. The service suite uses the same
algorithm with its own estimates and serial checks.

The [owned table](../../packages/db/owned-durations.json) uses the median
module time for each of 112 files from three successful pairs of hosted
PostgreSQL 16 jobs. Each first attempt reported all 112 files exactly once,
with no missing durations. The sample replaces 106 local estimates and the
fallback for six newer tests.

| Run                                                                                                      | Revision   | First command | Second command |
| -------------------------------------------------------------------------------------------------------- | ---------- | ------------: | -------------: |
| [#1556 PR](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/51709173986)   | `bea8cf79` |      120.31 s |        97.02 s |
| [#1556 main](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/51709748201) | `e6a09773` |      174.40 s |       141.14 s |
| [#1557 PR](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/51709928445)   | `55f2803b` |      171.72 s |       100.59 s |

These command totals were observed using the previous weights. The new
weights change the partition from 56 files per shard to 57 on the first and
55 on the second. Host speed, scheduling and serial checks can still differ.

### Issue #1481 verification status

The duration-weighted service and owned partitions, timing tables, and offline
dispatch proof were already present on main. The direct and finite-send durable
ingress jobs are separate integration paths, not the owned database shard pair.
The reweighting added no jobs or workers; this does not by itself prove that
hosted billed minutes stayed unchanged.

The issue's hosted observations include [the reweighting PR run](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/51711287776),
where owned jobs took 149 and 155 seconds, and [its main run](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/51711820254),
where they took 182 and 140 seconds. These are individual job durations, not a
controlled estimate of merge-wait savings. The issue also records that Phase 7
on `b88b4e48` using the original audit and one PR sample returned
`baseline-unavailable`. Later observed PR runs had other jobs on the critical
path; they do not establish the proposed 40–60 second saving per merge.

The CI maintainers still need a usable, comparable hosted baseline and Phase 7
verification on a rebalancing PR, including overall PR wall time and billed
runner minutes. An offline selection proof cannot supply those measurements.

Successful sharded `verify:owned` commands print one
`CTR_OWNED_FILE_MS_V1` line after cleanup. Each pair contains a file ID
and Vitest's module duration in rounded milliseconds. A skipped file has
a null duration. This measures tests and hooks. The phase total also
includes setup, collection and worker overhead.

To match a file ID to a path, take the first 16 lowercase hex characters
of the SHA-256 digest of its UTF-8 path relative to `packages/db`, with
forward slashes and no trailing newline. Use the exact revision tested.
For example, `test/database-verification.test.ts` has ID `1af41319dfdd3aa9`.

Only use complete, successful pairs of jobs from the same workflow run,
attempt and tested revision. Check that each discovered file occurs once
across the two shards. Discard partial, duplicate or unrecognized records.
The timing line is optional and bounded to 4,000 bytes. Unusable data
does not change the test result. The service jobs, unsharded runs and
separate idempotency invocation are excluded.

For a scheduling refresh, compare repeated runs with the same fixture and
worker configuration. Take the median of measured values for each file,
excluding nulls, and round up to at least one millisecond. Compare both
hosted jobs and the complete check run before claiming a speedup.

Run the offline selection and dispatch regression from the repository root after
the frozen dependency install:

```bash
node --test scripts/database-shards.test.mjs
python3 scripts/check_required_checks.py
python3 -m unittest discover -s scripts/tests -p test_database_job_partition.py -v
python3 -m unittest discover -s scripts/tests -p test_ruleset_scripts.py -v
```

The Node regression uses Vitest 5.1.2 to resolve both configs and glob their test
specifications. An independent recursive source scan verifies that the owned shards
cover every test file and the service shards cover every file outside the
reviewed exclusions. Removing or renaming an excluded suite fails the proof until
its coverage is reconciled. It checks the PostgreSQL preflight on both configs
and the presence of the `CTR_FIXTURE_TESTS`-gated suites in the shard union.
Each configured sequencer must select nonempty, disjoint shards, reproduce
the assignment under reversed discovery order and balance the measured load
including serial checks. The owned discovery test also inserts an untimed
file and verifies the default behavior for three shards.
A separate private temporary package runs real Vitest CLI shards against
passing synthetic assertions, including nested paths and whitespace in filenames.
Markers prove each file executes exactly once in the expected shard. A deliberately
failing synthetic assertion must retain a nonzero exit. Children use an environment
allowlist, exclude database/integration/provider inputs, and disable env-file
loading; only the owned temporary directory is removed afterward.

These are source selection and synthetic scheduling results. They do not qualify
repository PostgreSQL assertions, optional assertion modes, hosted wall time, or
production behavior. `vitest list --shard` alone is insufficient in pinned 5.1.2:
listing bypasses runtime execution sharding. Obtain actual hosted success of all
shards, every aggregate prerequisite, and all exact-head required contexts, plus
the required final-head independent reviews and protected merge with green main,
before closing the issue. Compare both service job durations and full PR wall
time. Other CI jobs may still determine total workflow duration.

The guard (`scripts/database_shards.py` + `scripts/check_required_checks.py`) uses
committed reviewed setup/command/service/archive expectations for all four sharded
database jobs (`database-work`, `database-work-2`, `database-owned`, and
`database-owned-2`) and rejects extra keys as well as omissions and changed values,
including inherited workflow environment or defaults changes. Update the contract
and its regression evidence together for an intentional future workflow change. To
roll back the split, revert the workflow, `packages/db/test/support/database-verification.ts`,
`scripts/database_shards.py`, `scripts/check_required_checks.py`, guard tests, and
this document together. Preserve all smoke gates, owned gates, deadlines, and
required branch checks.
