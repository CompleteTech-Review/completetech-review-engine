# Persisted mock review execution

This is an explicit offline execution path, tracked as partial work under #345,
#342 and #302. It runs the fixed heuristic mock agent through the existing review
pipeline and sanitized dry-run composer. It commits an immutable receipt and the
review run's terminal state together before reporting a result. It sends no GitHub
write and makes no live provider request. The normal unconfigured Temporal worker
continues to report `review_execution_not_configured`.

The caller is a trusted operator or server producer, not a public request. One
worker is bound to one operator-configured tenant. A queue message cannot select a
different tenant. The database credential must satisfy the checked tenant session
factory in [tenant-database.md](../architecture/tenant-database.md); migration
credentials are rejected, and `DATABASE_URL` is never used as a fallback.

## Configure and run

Apply migrations through 0024 using the separate migration role. Provision the
runtime role using the checked tenant session guidance, including privileges on
`review_execution_evidence`; it must not own tables or bypass RLS. An administrator
must already have created a tenant, repository, PR, full-text commit snapshot and
admitted/queued review run with matching foreign keys. This command does not
create those privileged bindings.

Set these process environment variables through the operator's normal secret
injection mechanism:

| Variable                       | Meaning                                                  |
| ------------------------------ | -------------------------------------------------------- |
| `CTR_REVIEW_EXECUTION_MODE`    | Exactly `mock`; no inferred/default execution mode       |
| `CTR_MOCK_TENANT_DATABASE_URL` | Checked runtime PostgreSQL connection secret             |
| `CTR_MOCK_TENANT_ID`           | Fixed lowercase UUID from trusted operator configuration |
| `CTR_MOCK_DATABASE_SCHEMA`     | Trusted schema name, defaults to `public`                |
| `CTR_MOCK_TIMEOUT_MS`          | Stage deadline from 1 through 10000 ms, defaults to10000 |

Build the workspace, then invoke the supported operator command from the repository:

```sh
pnpm --filter @ctr/worker execute:mock \
  <persisted-run-uuid> <expected-40-character-head> <owner/repository> <pr-number> --mock
```

The command prints identity, terminal execution status, decision and evidence digest.
It does not print snapshot content, findings, publication text or database credentials.
A non-completed stage, blocking/incomplete decision or persistence failure exits unsuccessfully. Completed evaluation
can have a blocking or incomplete decision; execution completion is distinct from
merge permission. No remote check is created by this command.

Starting the worker with the explicit environment selects the configured completion
activity. Set `CTR_MOCK_TASK_QUEUE_KEY` to a trusted deployment identifier of 1–48
lowercase letters, digits or hyphens, beginning with a letter or digit. Each distinct
database/schema and execution configuration for a tenant must have its own key;
only workers with identical trusted configuration may share it. The worker fails
startup if the key is missing or invalid. Unconfigured workers must omit the key.

A trusted workflow producer must use `reviewWorkflowTaskQueue(configuration, key, input)`
from `apps/worker/src/task-routing.ts` to select the workflow task queue with the
same validated configuration and key as the intended worker. It checks the tenant
and requires a persisted run ID; the executor independently checks the full binding.
The workflow and its activities use that queue. The tenant-specific queue is distinct
from the unconfigured queue and other tenants' queues. Queue names are routing,
not authorization: trusted deployment controls must prevent arbitrary pollers and
producers from using them. No workflow producer is implemented in this slice.

Trusted workflow input must contain `persistedRunId`
in addition to its tenant, repository, PR number and expected head. Without that
binding the configured activity rejects the request. Temporal's activity cancellation
signal reaches the stage and database transaction. The configured activity heartbeats
every 500 ms, with a five-second heartbeat timeout; cancellation is observed when
Temporal delivers it, not instantly when a remote cancellation is requested. The current worker transport still
uses the existing local-development topology; this feature does not qualify Temporal
Cloud credentials, namespaces, replay or production provisioning.

## Input, provenance and replay

The database selects and locks the persisted run and its snapshot, PR and repository
inside a checked tenant transaction. Exact head, tenant and repository/PR claims must
match. File input requires actual text: either `{path,content}` descriptors from an
owned fixture or captured GitHub descriptors carrying `filename`, `status` and
`content`. Removed GitHub files have `content:null` and are excluded explicitly.
Metadata-only, binary and missing-content snapshots are rejected. Input is limited
to 100 file descriptors, 512 KiB per file and 4 MiB total text, with a separate bounded
serialized receipt. The scanner's existing path/resource validation also applies.

The receipt retains the actual full input, original captured descriptors, frozen mock
configuration, result/findings and sanitized composer payload. Its input digest is
an execution projection digest, distinct from a GitHub capture envelope's
`contentHash`. It does not assert that an unavailable capture hash was checked.
Configuration explicitly identifies `ctr-mock/heuristic-v1` and `mock-v1`; changing
mock semantics requires a new configuration version. These are mock heuristic
observations, not proof that an external static scanner or sandbox executed.

The run row lock serializes duplicate attempts. A replay with the same retained input
and configuration returns the immutable existing receipt without executing the agent
again. Lock waits retain the database factory's four-second statement bound; a busy
duplicate may fail and be retried rather than wait indefinitely. Different input
or configuration under the same run is a conflict, even if
its head string matches. A different revision requires a separately admitted run.
Receipt changes/deletion are rejected by the database, including for the normal
table owner. The migration owner can intentionally remove protection during rollback;
these guards are not protection against a malicious database administrator.

The receipt is a bounded execution artifact. Normalized findings, votes, agent rows,
external evidence objects and live publication-intent consumption remain separate
work. No fabricated votes, provider fingerprint or tool provenance is synthesized.

## Failure and cancellation

The fixed pipeline runs in an owned Node worker thread with a 256 MiB old-generation
heap bound. Its existing anchor worker is separately bounded. Repository text is
parsed as data; arbitrary repository code and commands are never executed. This is
resource control for this fixed offline program, not a production sandbox.

On stage timeout or cancellation the supervisor terminates and awaits its exact
worker before releasing a result. The executor also retains and drains that stage
when the database factory rejects first, including cancellation and generic database
failure; releasing the database race does not release worker ownership. Failure, timeout and cancellation carry an
incomplete decision, never a passing result. A required-work failure is not relaxed
by fail-open mapping. Successful evaluation that finds a blocker remains completed
execution with a blocking decision.

The receipt insert and terminal run update commit atomically. Timeout maps to the
existing run `failed` state while retaining `timed_out` in the receipt. No successful
result is returned if any database operation or COMMIT fails. Cancellation during
persistence can roll back the transaction, leaving the prior admitted/queued state
with no receipt; the caller then receives failure, not a claim of durable cancellation.
A process crash has the same transactional rollback behavior. Retry uses the run's
retained identity and either replays a committed receipt or performs the still
uncommitted work. Operator inspection should distinguish those cases.

## Rollback and remaining acceptance

### Issue #345 acceptance evidence

One admitted execution can now run the controlled observed path as two sequential
owned stages within the same store callback and receipt. The second stage starts
only after the first worker has terminated. Both use the configured timeout
mechanism, and the sequence passes each stage only the remaining overall deadline.
A required stage failure, timeout or cancellation stops the sequence and maps to
an incomplete decision with no result or publication. The unobserved fixed mock
path remains one stage. This adds sequential execution evidence; it does not add
parallel stages or provider selection.

The [bounded stage tests](../../packages/review/test/bounded-mock-stage.test.ts)
cover worker completion, timeout, cancellation, cleanup and independent concurrent
runs. The native worker observer also rejects a termination acknowledgement after
the worker exits, for both fixed and observed worker data, and verifies the
incomplete failure and abort-listener removal. The
[sequence cleanup tests](../../apps/worker/test/mock-sequence-cleanup.test.ts)
drive the real `executeMockStageSequence` through first and second stage cleanup
rejection, verify publication withholding and no later worker start, race delayed
cleanup rejection with cancellation, and complete a successful subsequent sequence
with every worker drained. The [worker tests](../../apps/worker/test/mock-execution.test.ts) exercise the
controlled sequence through `createMockReviewExecutor`, alongside explicit
configuration, tenant binding and persistence failures. The
[stage failure persistence tests](../../apps/worker/test/stage-failure-persistence.test.ts)
trace second-stage failure, cancellation and timeout through the real sequence to
the observed execution commit callback, verifying incomplete decisions, reason
mapping, empty observations, omission of the first stage's publication, commit wait
and rejection propagation, and a completed blocking control. The
[first-stage stop through replay tests](../../apps/worker/test/first-stage-stop-through-replay.test.ts)
follow first-stage timeout, failure and cancellation (including cancellation while
cleanup is pending) through the real `createMockReviewExecutor` and
`executeMockStageSequence` with controlled stage functions and an in-memory store
double. They verify stage invocation counts, terminal reasons, incomplete decisions,
absence of publication and observations, commit gating for successful completion,
the distinction between a rejected commit and a replayable receipt, and a fresh
successful run after failure. That store double is only an in-memory map keyed by
tenant and run ID: it does not exercise PostgreSQL row locking, RLS or tenant-role
privileges, input or configuration conflict detection, digest calculation,
immutability triggers, transactional rollback, or statement/lock timeouts. Its
controlled stage functions also do not exercise owned worker-thread termination,
heap bounds or native cleanup rejections, which remain covered by the bounded stage
and sequence cleanup suites. The
[store tests](../../packages/db/test/review-execution-store.test.ts) retain replay,
conflicting-input, concurrency and tenant-isolation coverage with PostgreSQL.
Disposable PostgreSQL replay and isolation still require the owned fixture database
test command; this environment does not provide that service.

The M2 replacement criterion remains open: the E13 team must implement and migrate
the runner to the interpreter under CTR-E13-F02-T06. The
[workflow document contract](../architecture/workflow-document.md) is validation,
not an executing interpreter; this evidence does not establish M2 completion.

Disable explicit mock execution by removing all five execution variables in the
configuration table and `CTR_MOCK_TASK_QUEUE_KEY` from the worker environment.
With all six removed, the worker returns to its incomplete scaffold behavior;
leaving the queue key set causes startup to fail closed. Stop admitting mock runs
before deploying an older binary. Retain receipts for audit; do not drop the table
or delete evidence to roll back application behavior. Migration0024 down deletes
the receipt table and is only suitable for disposable test databases; production
schema rollback requires a separate reviewed preservation plan.

Real GitHub snapshot persistence/admission, webhook queue consumption, normalized
findings/history, real model selection, authenticated publishing, Temporal service
history and sandbox-repository milestone acceptance remain open. This path does not
close #341, #345, #342 or #302 by itself. The unavailable original specification is
tracked under #236; the rules above are the bounded implemented replacement contract.
