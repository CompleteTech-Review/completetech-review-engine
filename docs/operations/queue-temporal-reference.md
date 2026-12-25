# Queue-to-Temporal local reference

This is an explicitly local, synthetic review pipeline. It connects the durable
webhook outbox reference to snapshot admission and a fixed Temporal workflow. It
does not establish Temporal Cloud deployment, registered GitHub App acceptance,
production queue durability, planner execution or a published GitHub check.

The consumer resolves the opaque reference using a separately credentialed,
read-only routing projection. A checked tenant transaction then validates retained
signed delivery bytes, queued state and the active installation/repository binding.

For an open draft, a verified `opened`, `reopened` or `synchronize` event returns
`draft_skipped` after receipt deletion. The consumer keeps polling. The skip
applies only to that delivery and creates no snapshot, run or handoff. A later
`ready_for_review` delivery can admit the same head. Review admission requires
an explicit non-draft state on both live metadata reads around capture. An
unavailable or stale capture retains the receipt for recovery.

The consumer checks the live Review App binding, PR number, draft state and
head again under the prepared handoff lock before its first attempt. On
`draft_held` the run has already been admitted. The prepared handoff remains
available for a later same-head ready event without starting a workflow.

For eligible reviews, snapshot admission captures immutable files and records the run. A canonical
per-run handoff records its exact snapshot, head, content hash, namespace and queues.
The first start attempt is committed before any Temporal start request.

An accepted start response alone is insufficient. The adapter verifies the actual
workflow type, task queue, memo and bounded input in the first Started history event,
then commits its run ID before deleting the SQS receipt. A lost response remains
uncertain and retryable through the same deterministic workflow ID. The ten-minute first-attempt retry window covers the consumer's 120-second SQS
visibility lease and bounded processing time, while verified namespace retention
must be at least one day. An expired unresolved start is unavailable; it must not silently create another execution.
The `handed_off` result confirms this durable handoff. Review completion is tracked separately.

## Processes and credentials

Run `pnpm --filter @ctr/worker queue:reference --help` for the consumer command and
`pnpm --filter @ctr/worker worker:reference --help` for the worker command. Both
require `CTR_QUEUE_REFERENCE_MODE=local-synthetic` and `BILLING_MODE=disabled`.

The consumer uses these explicit trusted settings:

- `CTR_SNAPSHOT_TENANT_ID`, `CTR_SNAPSHOT_TENANT_DATABASE_URL` and optional
  `CTR_SNAPSHOT_DATABASE_SCHEMA` select one tenant and its checked database role.
- `CTR_QUEUE_METADATA_DATABASE_URL` selects the separate metadata-only role in
  that database. It must not read tenant payload tables or execute definer functions.
- `CTR_QUEUE_SQS_ENDPOINT`, `CTR_QUEUE_URL` and optional `CTR_QUEUE_REGION` select
  one loopback local SQS service and standard queue.
- `CTR_QUEUE_TEMPORAL_ADDRESS` and `CTR_QUEUE_TEMPORAL_NAMESPACE` select a literal
  loopback service and a `ctr-reference-` namespace.
- `CTR_QUEUE_ORCHESTRATOR_TASK_QUEUE` and `CTR_QUEUE_AGENT_TASK_QUEUE` select two
  distinct queues, each starting with an alphanumeric character and containing
  only alphanumeric characters, dots, underscores or hyphens. Their defaults are `ctr-reference-orchestrator-v1` and
  `ctr-reference-agents-v1`.

Snapshot capture additionally needs the supported GitHub App signing configuration
documented by snapshot admission. The consumer does not derive tenant authority or
credentials from a queue body. It never falls back to a migration database URL.

The activity worker uses `CTR_MOCK_TENANT_ID`,
`CTR_MOCK_TENANT_DATABASE_URL`, optional `CTR_MOCK_DATABASE_SCHEMA`,
`CTR_REVIEW_EXECUTION_MODE=mock` and optional `CTR_MOCK_TIMEOUT_MS`, together with
the same explicit namespace and queue settings. It does not need the consumer's
routing or GitHub App credential. It loads admitted source inside a checked tenant
activity and persists the immutable execution receipt before returning a terminal
result. Workflow inputs, results and fixed errors contain references/status only;
captured source and credentials must not enter Temporal history.

A valid send can become visible before ingress commits its queued confirmation.
That authoritative `not_queued` state receives a five-second visibility backoff
and a `deferred` result; continuous consumption remains available. It is never
acknowledged or interpreted as a completed review.

Unknown tenants, planner messages, malformed deliveries and unsupported events are
not acknowledged. The consumer applies one bounded visibility backoff, reports
unavailable and stops polling. Do not deploy this review-only reference consumer
onto an arbitrary shared production queue and interpret that behavior as healthy
planner routing.

## Cancellation and recovery

On `converted_to_draft`, the consumer revalidates the signed delivery and checks
the current PR through the bound Review App. The consumer locks existing
handoffs for that tenant, installation, repository and PR before the live
read. A new ready run cannot enter that selection while the response is in
flight. A live non-draft supersedes an uncommitted conversion. If the PR is still a
draft, a push since the event does not exempt outstanding earlier heads.
Unavailable or malformed identity retains the message.

The consumer checks the configured topology and verifies a pinned execution
against the first Temporal history event before requesting cancellation.
For an uncertain start it can recover and persist the verified run ID.
If no execution is visible, the conversion stays retryable with a five-second
visibility backoff. A retry for a draft or superseded head can only look up
an already attempted execution. It cannot issue a new start.

Migration 0071 records one immutable cancellation intent per tenant and
review run, including committed attempts without a start response. It binds
the Review App outbox reference to the canonical handoff. A known execution
also records its exact Temporal run ID. Until an unknown attempt is verified,
the consumer can only look up the execution. A missing response is never
a reason to authorize another start, even if the PR becomes ready. If an
execution never appears, the outstanding attempt needs operator investigation.
The consumer needs `SELECT, INSERT` on `review_draft_cancellations`
and column-level `SELECT` on `tenant_id`, `review_run_id` and `temporal_run_id`
of `review_transport_outcomes` within its tenant. Outcome details and writes
remain private to the execution role. The fixture
grants these separately from the execution role. Apply the migration before
deploying the consumer. Stop the consumer before rollback. The inverse refuses
to discard retained intents, so keep the table when reverting code with data.

The consumer commits intent under the handoff lock before contacting Temporal.
If the response is lost, the original reference can retry the same intent
even after a ready transition. A concurrent same-head ready delivery returns
`deferred` with `draft_cancellation_pending` until the reconciler records the
pinned transport outcome. It then returns `terminal_replay`. The existing
[processing key](../architecture/idempotency-keys.md) keeps the original
review and reservation for that snapshot.

`draft_conversion_handled` means the event was superseded, no work remained,
or each running target accepted a cancellation request. The reconciler
records terminal transport state separately. Completion can win the race.
A draft event never replaces a committed decision, releases a reservation
or authorizes rerunning an already terminal review of the same snapshot.

`queue:reference cancel-before-start <reference-uuid>` permanently cancels only an
exact prepared handoff for which no start attempt was recorded. The billing store
can perform the same compare-and-set inside its own checked transaction. An
attempted/started workflow, a missing Temporal description or an uncertain response
does not prove that work never started and cannot authorize a refund.

Cancellation before receipt deletion leaves the message available for retry
after the visibility timeout. Once deletion begins, a shutdown or processing
deadline can leave its outcome unknown. The launcher reports
`{"kind":"unavailable","reason":"acknowledgement_unknown"}` and still exits
unsuccessfully. Allow normal redelivery to reconcile against the committed
handoff or planner disposition. An ambiguous acknowledgement does not prove
that processing failed or that a retry will arrive.

Consumer shutdown retains pending durable work. Workflow retries revalidate the
canonical admitted references and execution authority. A failed or cancelled
business review remains incomplete; neither replay nor a successful SQS delete
converts it into a passing review.

## Verification boundary

The joined CI test starts the lease-retry fixture first. After its consumer
receives a message and crashes before requesting the workflow, the parent starts
the roundtrip fixture. Each fixture owns a separate database cluster, SQS queue
and Temporal server. The second fixture uses the real visibility wait to test
signed HTTP redelivery, duplicate queue delivery, command replay and recovery.
The first measures at least 120 seconds from its confirmed crash checkpoint
before retrying the original message. Neither fixture changes the lease duration.

The wrapper requires both results and waits for cleanup on failure. The workflow
requires exactly one passing combined case and fails if the test is skipped.
The replay proof counts delivery, outbox, run, handoff and execution evidence
records in the supported mock execution mode. It does not exercise publication
or billing effects.

Focused consumer, protocol and activity tests supplement the required real
PostgreSQL, SQS and Temporal joined tests. The official standalone Temporal CLI
and pinned SDK have passed an owned local RPC feasibility check; this is not a
workflow execution test. The joined service suite, migration catalog, complete
repository gates, two independent exact-head reviews, required CI and resulting
main verification must all be recorded before this integration can merge.

Migration 0035 retains canonical handoffs and per-reference receipts under forced
tenant RLS. Its downgrade refuses retained work rather than deleting it. Rollback
disables the consumer/worker while preserving durable handoff and execution data.

The owned PostgreSQL snapshot fixture applies the complete migration chain using
its migration administrator because migration 0028's cross-tenant foreign-key
validation fails under the FORCE-RLS table owner without a tenant context. Runtime
calls still use a distinct checked `NOBYPASSRLS` login. This fixture correction
proves no owner-only or AWS deployment migration path; that validation remains a
separate deployment follow-up.
