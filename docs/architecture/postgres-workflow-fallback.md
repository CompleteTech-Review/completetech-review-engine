# PostgreSQL durable workflow fallback spike

- **Tracking issue:** [#439](https://github.com/CompleteTech-Review/completetech-review-engine/issues/439)
- **Review owner:** Workflow architecture maintainer
- **Status:** Offline evaluation and recommendation, pending maintainer review

## Recommendation

Keep Temporal Cloud as the selected engine under [ADR 0009](../adr/0009-temporal-deployment.md).
Retain DBOS Transact TypeScript with PostgreSQL as a contingency candidate for **new runs** if the
Temporal Cloud decision is revisited. DBOS offers primitives for durable execution, deterministic
recovery and queued work. The application would still need an engine adapter, a version-aware
interpreter, equivalent recovery guarantees across the queue handoff, and idempotent external effects.
Any switch requires an owner-accepted amending ADR and a cutover plan with the workflow-history
migration plan required by ADR 0009. The proposed history disposition is to drain or resolve
in-flight workflows on Temporal and retain their histories and audit references under the approved
retention policy before decommissioning the engine. Route newly admitted runs to DBOS only after the
cutover. An unresolved start stays bound to its original engine until reconciled. The DBOS migration guide maps application code and describes distinct
execution identities. Temporal uses a workflow ID and run ID, while DBOS uses a workflow ID.
[DBOS migration guide](https://docs.dbos.dev/explanations/migrating-from-temporal)

## Evidence and scope

This paper evaluation traces to `CTR-REQ-045` and issue #439's references to Product Spec v1.2
§§12, 14 and 15. The original specification is unavailable under
[#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236).
The [replacement workflow document contract](workflow-document.md) and
[workflow storage contract](workflow-schema.md) supply the graph and version requirements.
The current [review workflow](../../apps/worker/src/workflows.ts) calls prepare and complete activities
on its trusted task queue, with bounded retries and a completion heartbeat timeout. Its
[scaffold test](../../apps/worker/test/workflows.test.ts) expects an incomplete result. The document
parser and review outcome reducer supply interpreter contracts, while a full multi-turn DAG interpreter
and its end-to-end replay semantics remain to be demonstrated.

[#438](https://github.com/CompleteTech-Review/completetech-review-engine/issues/438) is still the
native blocker and owns hosted orchestrator, agent and publisher topology. This requirements
comparison can proceed in parallel using the repository's current contracts. The accepted hosted
topology is an input to any later trial, especially for queue separation, worker identities and
recovery ownership. The [local reference runbook](../operations/queue-temporal-reference.md) describes
the evidence boundary of the existing mock path. This spike reads code, test assertions and official
DBOS documentation. It makes no changes to runtime, security boundaries or control planes and
records no runtime trial, performance result or deployment approval.

## Fit against interpreter requirements

| Requirement and repository evidence                                                                                                                                                                                                                                                                                                                                                                                | DBOS fit and remaining work                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pinned DAG, deterministic replay and bounded fan-out.** The [document validator tests](../../packages/core/test/workflow-document.test.ts) cover graph rules including dependency and continued-context constraints. Scheduling must derive from dependencies with a stable tie-break to preserve step order through replay.                                                                                     | DBOS checkpoints step outcomes in PostgreSQL and requires deterministic step order. Ordered step reservations or stable child workflow IDs could represent parallel branches. Pin the document hash, graph interpreter and application version. Keep compatible workers available for in-flight versions and prove that changing branch completion order preserves the join. [Workflows](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial), [versioning](https://docs.dbos.dev/typescript/tutorials/upgrading-workflows)                                                                                                                                                                                                                                                                                       |
| **Multi-model turns, independent review, consensus, arbitration and remediation.** The [document contract](workflow-document.md) defines fresh and continued context, consensus and bounded re-review. The [outcome reducer tests](../../packages/core/test/workflow-state.test.ts) cover absent required work, inconsistent decisions and order independence.                                                     | Checkpoint opaque, tenant-bound result references. Keep provider calls and nondeterministic reads in steps. The interpreter still owns context chaining, independent reviewer state, deterministic consensus, arbitration, iteration limits and fail-closed outcomes. DBOS workflow completion cannot serve as review approval. [Steps](https://docs.dbos.dev/typescript/tutorials/step-tutorial)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Durable admission and replay.** The [queue orchestrator tests](../../apps/worker/test/queue-orchestrator.test.ts) require committed confirmation before receipt deletion, current authority on replay, and recovery without recapturing frozen inputs. The [handoff integration tests](../../packages/db/test/workflow-handoff.integration.test.ts) assert convergence, canonical identity and tenant isolation. | An explicit DBOS workflow ID can deduplicate starts. Require retained evidence tying the exact canonical input and digest to the accepted execution, queue and application version before confirming the handoff. Reconcile a lost start response and refuse to recreate a previously confirmed execution after history deletion. Keep authoritative admission, start identity and confirmation in application storage. Queue deduplication covers an active window, so durable identity must survive that window and retention. [Workflow IDs](https://docs.dbos.dev/typescript/tutorials/workflow-tutorial), [queue deduplication](https://docs.dbos.dev/typescript/tutorials/queue-tutorial), [retention](https://docs.dbos.dev/production/retention/)                                                                  |
| **External effects, budget and cancellation.** The [adapter tests](../../apps/worker/test/temporal-handoff.test.ts) cover ambiguous starts, mismatched identity and cancelled handoffs. The [idempotency contract](idempotency-keys.md) and [publication safety tests](publication-safety-tests.md) describe application-owned effect and publication controls.                                                    | DBOS transactions can checkpoint a qualifying PostgreSQL commit exactly once. External calls in interrupted steps may repeat, including if an earlier executor remains active during recovery. Preserve tenant-scoped effect keys, reservations and receipts. Reconcile ambiguity without assuming a failed call or refunding a reservation. Map deadlines, heartbeat or stuck-work detection, bounded attempts and cancellation by behavior. Durable messages can carry wake-ups for human gates, with role and run authority checked in the application. [Transactions](https://docs.dbos.dev/typescript/tutorials/transaction-tutorial), [concurrent executions](https://docs.dbos.dev/explanations/concurrent-executions), [workflow communication](https://docs.dbos.dev/typescript/tutorials/workflow-communication) |
| **Queue and recovery operations.** The [reference runbook](../operations/queue-temporal-reference.md) distinguishes ingress, orchestration and execution roles and describes lease and recovery behavior.                                                                                                                                                                                                          | DBOS queues provide concurrency controls. Prove worker placement and permission separation against #438 and preserve the SQS admission handoff. Select and drill cross-worker recovery via Conductor or operator-managed coordination. Define PostgreSQL backup, restore, capacity and retention against the reconciliation window. DBOS checkpoints do not establish the required recovery objectives. [Queues](https://docs.dbos.dev/typescript/tutorials/queue-tutorial), [recovery](https://docs.dbos.dev/production/workflow-recovery)                                                                                                                                                                                                                                                                                |

## Recovery operations and licensing

- **Managed Conductor.** Workers connect to the control plane over an outbound WebSocket.
  Conductor detects failed executors and asks healthy workers to recover from checkpoints, which
  supports high availability. The team still operates PostgreSQL and needs to review egress,
  control-plane operator access, support access, and where metadata and any viewable workflow
  data are processed. Verify the terms and enforcement of application-side metadata-only mode.
  [Conductor overview](https://docs.dbos.dev/conductor/overview),
  [recovery](https://docs.dbos.dev/production/workflow-recovery)
- **Manual coordination.** Operators own liveness detection, the decision to trigger recovery
  for an executor, and ensuring a compatible worker is available. DBOS fences checkpoint writes
  by workflow ownership. A worker that loses ownership can still repeat an external effect before
  reaching its next checkpoint, so effect idempotency and reconciliation are required. Monitor
  stale work and recovery latency, and drill lost workers, overlapping executors and database restore.
  [Recovery](https://docs.dbos.dev/production/workflow-recovery),
  [concurrent executions](https://docs.dbos.dev/explanations/concurrent-executions)
- **Licensing.** The TypeScript core SDK is MIT-licensed. Transact Enterprise is a commercial
  extension, and the current TypeScript Conductor integration requires the matching Enterprise
  package. Managed Conductor service terms and the self-hosted Conductor software license are
  separate from the core license. Confirm pinned versions, required features and applicable
  commercial or service terms before authorizing a trial.
  [TypeScript package](https://github.com/dbos-inc/dbos-transact-ts/blob/main/package.json),
  [Transact Enterprise](https://docs.dbos.dev/explanations/transact-enterprise),
  [Conductor integration](https://docs.dbos.dev/conductor/overview),
  [Conductor software license](https://www.dbos.dev/conductor-license)

## Verification and follow-up

For this document, run Prettier on the Markdown file and check the diff and repository-relative links.
The workflow architecture maintainer should review the mapping against the linked assertions and
record acceptance of the recommendation on #439. The linked tests describe baseline behavior and
the static comparison provides no evidence of DBOS parity.

Before authorizing a trial, settle the hosted topology and identify the interpreter implementation
and fixtures that will serve as its baseline. Review DBOS version and license, ownership of recovery
and the PostgreSQL system database, data retention, residency and access controls, operational cost,
and recovery time and data-loss objectives. Check that workflow history, errors and operator tooling
preserve the existing payload and tenant boundaries. Keep model context and signed ingress payloads
in approved tenant storage. Trial and adoption decisions need separate owner approval under ADR 0009.

A later isolated trial with synthetic data should reuse the baseline failure cases as acceptance
criteria, then test these boundaries with actual PostgreSQL and independently restarted workers:

1. Interrupt before start, after engine acceptance but before confirmation, and after confirmation but
   before SQS acknowledgement. Redeliver the reference. Require one admitted execution, matching
   canonical input, no early acknowledgement, and no recreation of an expired confirmed execution.
   Include mismatched identity, revoked authority and pre-start cancellation.
2. Interrupt before checkpoint and after an external side effect succeeds but before its receipt
   persists. Recover on a second worker, including overlap with the first. Require one logical
   publication and settlement per effect key, no duplicate eligible charge, and fail-closed status
   for ambiguous required results.
3. Replay a pinned multi-model DAG with different branch completion orders and through a worker
   upgrade. Compare fresh and continued context, independent reviews, consensus, arbitration,
   bounded remediation, budget exhaustion, human timeout and cancellation with the baseline.
4. Drill PostgreSQL restore and lost-worker recovery, including retention and terminal failures.
   Measure recovery against approved objectives and verify role boundaries, queue isolation and
   operator visibility. Use the evidence to decide whether to prepare an amending ADR and cutover
   plan.

Rollback for this spike is a revert of this Markdown change. There is no runtime or data rollback.
