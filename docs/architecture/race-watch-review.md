# RaceWatch review contract

This offline replacement rubric corresponds to `race-watch-review-rubric` 0.1.0 in the existing RaceWatch manifest. The original product specification is unavailable; this contract does not establish its wording or owner approval.

Review the changed code and available context for concurrent actors and shared resources. Identify the affected location, actors, possible interleaving or lock dependency, impact and a concrete correction. Treat missing context as unknown; do not assert a tool or test ran without evidence.

- Threads: shared reads and writes, publication, ownership and lifecycle across threads.
- Async tasks: suspension points, cancellation, shared state and ordering across awaited work.
- Worker pools: overlapping work, resource limits, starvation and coordination between workers.
- Locks: acquisition order, lock scope, release on error, reentrancy and wait cycles.
- Jobs: retries, duplicate delivery, idempotent effects, overlapping execution and shutdown.
- Event handlers: concurrent or reordered delivery, duplicate events and dependent side effects.

| Actionable output                                              | Finding type             | Maximum model evidence |
| -------------------------------------------------------------- | ------------------------ | ---------------------- |
| Conflicting accesses and a possible harmful interleaving       | `race-condition`         | `model_inferred`       |
| Cyclic waits or lock dependencies that may prevent progress    | `deadlock`               | `model_inferred`       |
| Dependent operations or events that can run in an unsafe order | `ordering-risk`          | `model_inferred`       |
| Missing, inconsistent or incorrectly scoped coordination       | `unsafe-synchronization` | `model_inferred`       |

`concurrencyEvidence` describes the observed code and possible execution; it is not independent proof of a reproduced race or deadlock. These ceilings apply to this model-output contract. The existing evidence pipeline must independently assign any stronger level from trusted evidence; tool names or CI text alone do not establish that level. Model-inferred findings are advisory under default policy.

`buildRaceWatchPrompt` preserves the shared PR context as the first message, followed by specialist instructions. The marker check does not authenticate it: the caller must verify tenant, run, head, digest and authorization. This template neither configures provider caching nor proves a cache hit. `RaceWatchFindingSchema` extends the shared finding with a finding type and concurrency evidence, enforces the agent, open status and model evidence, and rejects unknown fields including verdicts and decisions. Deterministic policy owns decisions.

The shared stage currently uses a generic prompt and finding envelope and requires the output identifier `findings`; the manifest declares `specialist-finding`. This contract is not wired into live stage execution. The runtime owner must reconcile the manifest/output contract, connect and validate the rubric and extension at the stage boundary, and demonstrate shared-prefix caching with an approved provider. Tier 0 collection, enhanced CI ingestion and evaluation belong to separate tasks. No live review was performed.
