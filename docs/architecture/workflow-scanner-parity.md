# Offline scanner-to-specialist M1 parity

[m1-dispatch-parity.test.ts](../../apps/worker/test/m1-dispatch-parity.test.ts) checks a single specialist node starting directly after the trigger. [workflow-scanner-parity.test.ts](../../apps/worker/test/workflow-scanner-parity.test.ts) extends that offline parity coverage to a legal four-node graph (`start -> scan -> review -> finish`) where a `shared_scanner` node feeds a `specialist_agent` node through `createScannerSpecialistHandlers` and `dispatchWorkflowNode`.

## What the local replay proves

- **Direct vs. dispatched parity**: For clean output, a blocking static finding, and unavailable required evidence (`mandatoryTool.status: 'missing'`), running the scanner and specialist through the pinned dispatcher yields the same `ReviewOutput`, `computeAgentDecision` outcome, `deriveWorkflowState` state, and `mapWorkflowStateToCheck` conclusion as direct evaluation of the same synthetic evidence.
- **Scanner failure containment**: When the scanner rejects, the dispatcher emits only `{ nodeId: 'scan', status: 'failed' }` with no output and without leaking the error message. Graph replay marks `review` and `finish` as `prevented`, rejects dispatching `review` as not ready, and never invokes the specialist.
- **Midway serialization and resume**: Serializing the completion ledger and node outputs to JSON after `start` and `scan` and resuming with fresh handlers returns `already_completed` for `scan` without calling the scanner again, passes the deserialized scan output into `review`, and matches direct evaluation at `finish`.
- **Pin mismatch rejection**: Changing the workflow `contentDigest` or `version` prevents reusing the recorded ledger, and changing the pinned specialist `manifestVersion` in the run inventory fails `review` with `handler_failed` without invoking the specialist.

## What remains unverified

- **Temporal deployment and durable replay**: No Temporal server, worker bundle, or workflow history replay is exercised.
- **Real scanner and provider invocation**: The scanner and specialist are deterministic in-memory fixtures; no Semgrep/CodeQL binary, sandbox, model provider, or network call runs.
- **Persistent storage and concurrency**: Completion records and outputs are held in memory and round-tripped through JSON inside one test process; PostgreSQL/S3 persistence, atomic claim-and-commit transactions, and concurrent worker serialization are not tested.
- **Runner replacement**: The existing M1 runner is not removed or migrated in this change; full corpus equivalence on Temporal remains open for #794.
- **Full §13 stage telemetry**: Only the dispatcher's minimal `{ nodeId, status }` completion records are verified, not the full stage record schema or audit trail required by #792.
