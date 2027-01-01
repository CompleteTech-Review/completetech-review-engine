# Offline workflow commit readback

`reconcileWorkflowCommitReadback` resolves the offline evidence gap after `commitWorkflowNodeCompletion` returns `acknowledgement_unknown`. It takes the captured `WorkflowCompletionCommitRequest`, the pinned workflow selection and document, an injected read-only snapshot reader, and a caller-supplied output comparator.

Before calling storage, it validates the caller's tenant, run, pinned version, graph key, version, and content digest, replays both `expectedLedger` and `ledger` through `replayWorkflowGraph`, checks that `ledger` is a single ready-node advancement from `expectedLedger`, and enforces that a failed record has no node output in the proposed output map. Any invalid caller input throws before the reader is invoked.

Readback performs exactly one `reader.readSnapshot({ tenantId, runId, versionId })` call and never invokes node handlers, commits, or retries.

Outcomes:

- `confirmed_committed`: observed bindings, pin, replayable ledger, and output keys/values match the captured proposed commit exactly.
- `unchanged_predecessor`: observed bindings, pin, and replayable ledger match the captured predecessor revision exactly. This does not authorize a blind retry.
- `conflict`: observed snapshot is malformed (`invalid_snapshot`), has mismatched tenant/run/version (`binding_mismatch`), has mismatched key/version/digest (`pin_mismatch`), fails `replayWorkflowGraph` (`invalid_ledger`), has strictly more records than the proposed ledger (`later_revision`), differs from both predecessor and proposed ledger such as a concurrent sibling advancement (`ledger_mismatch`), or has an identical proposed ledger with differing or incomparable outputs (`outputs_mismatch`).
- `unavailable`: the reader returned no snapshot (`not_found`) or threw (`read_failed`).

## Limits of comparison and offline scope

- Output equality depends entirely on the caller-supplied `outputsEqual` comparator; the helper treats any return value other than strict `true` or any thrown exception as `outputs_mismatch`. Deep structural equality, numeric edge cases (`NaN`, `-0`, `BigInt`), key ordering, and binary buffer independence are the comparator's responsibility.
- Later revisions are treated conservatively as `conflict` (`later_revision`) rather than confirmed, even when the proposed node record appears in the extended ledger, because readback alone does not prove the proposed output payload survived subsequent writes intact.
- Returned output maps are shallow null-prototype copies of the observed snapshot's own enumerable properties; callers must treat nested values as read-only or clone them as needed.
- The helper is strictly offline and does not include a database adapter, migration, Temporal integration, authorization layer, or retry policy. Callers remain responsible for tenant authorization, trusted storage snapshots, and deciding how to handle `unchanged_predecessor`, `conflict`, or `unavailable`.

`apps/worker/test/workflow-commit-readback.test.ts` covers throwing before and after commit, changed output under an identical ledger, failed node without output, wrong run/tenant/version bindings, concurrent sibling advancement (both competing and later revision), missing snapshot and reader failure, pin/ledger mismatch, comparator exceptions, and pre-read input validation.
