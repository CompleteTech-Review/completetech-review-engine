# RecoveryGuard review contract

The existing [manifest](../../schemas/specialists/agent-recovery-guard.v1.json) declares this scope, baseline and optional CI sources. This offline contract corresponds to `recovery-guard-review-rubric@0.1.0`. It is an engineering interpretation, not recovered specification wording or an owner decision.

Inspect changed behavior and available context. Cite the affected recovery target and location, explain impact and suggest a concrete remedy. Incomplete context does not prove system-wide absence. Do not invent recovery objectives, tool executions or successful restores.

- Backups: examine coverage, schedule, retention, integrity, access and dependencies such as encryption keys; distinguish configuration from a demonstrated restore.
- Snapshots: examine coverage, consistency, retention and whether dependent data can be recovered together.
- Restore procedures: examine documented steps, prerequisites, access, ordering and verification for the affected system; flag missing or unusable procedures only as supported by context.
- DR automation: examine triggers, ordering, dependencies, failure handling and repeatability; configuration alone does not prove execution.
- Failover: examine activation, data consistency, dependencies and return to service against stated objectives. Do not invent RPO or RTO targets; compare available measurements to explicit objectives and identify missing evidence.

| Actionable output                    | Finding type                 | Maximum evidence level |
| ------------------------------------ | ---------------------------- | ---------------------- |
| Unrecoverable backup or snapshot     | `unrecoverable-backup`       | `runtime_verified`     |
| Recovery point or time objective gap | `rpo-rto-gap`                | `runtime_verified`     |
| Missing recovery procedure           | `missing-recovery-procedure` | `runtime_verified`     |

These ceilings describe possible support from independently trusted matching evidence, not evidence assignments. Without CI evidence RecoveryGuard findings reach at most `model_inferred`. The model finding schema accepts only that level, including when CI evidence is supplied; neither the prompt nor schema runs a tool or promotes claims in context. Matching isolated restore drills and RPO/RTO measurements could support higher levels only through a separately trusted evidence pipeline.

`buildRecoveryGuardPrompt` uses the shared system instruction and unchanged PR context before specialist instructions for a common prefix. Its marker check does not authenticate the context: the caller must authorize and bind the artifact to the run and head. It does not configure or prove provider caching. The strict `RecoveryGuardFindingSchema` extends the shared finding with type and recovery target, accepts only open RecoveryGuard model findings and rejects extra fields including verdicts and decisions. Deterministic policy remains responsible for decisions.

The existing shared stage has a common context prefix and generic model-finding validation, but does not resolve this rubric, invoke this template or validate this extension; its `findings` output identifier differs from the manifest's `specialist-finding`. The runtime owner must integrate reference resolution and extension validation and reconcile that output contract, and verify provider caching. The original specification sections are unavailable for owner verification. Baseline tools, CI ingestion and the evaluation floor belong to separate tasks; no live review was performed.
