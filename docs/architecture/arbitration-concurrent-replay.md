# Concurrent arbitration recorder replay

`packages/review/test/arbitration-concurrent-replay.test.ts` exercises the
`evaluateAndRecordArbitration` recorder contract under overlapping calls for
the same review using a deterministic in-memory recorder with explicit barriers
around commit and acknowledgement.

## What the tests establish

- **Single canonical winner across orderings.** Equivalent batches submitted
  concurrently with reversed finding, evidence, roster, vote and dependency
  ordering canonicalize to the same record set. A serialized recorder commits
  one batch for the `(tenantId, runId, headSha)` scope and returns `replayed`
  for equivalent overlapping or later retries.
- **No decision leakage on conflict.** Competing batches that differ only in
  verifier evidence (`verdict` or `evidenceLevel`) or a single dissenting vote
  receive `{ status: 'incomplete', reason: 'conflict' }` with no `records`
  property. The committed winner remains unchanged, including findings without
  dissent and severity-veto outcomes alongside them.
- **Recovery from lost acknowledgement.** If the recorder commits a batch and
  then fails before acknowledging, `evaluateAndRecordArbitration` returns
  `{ status: 'incomplete', reason: 'recording_failed' }` without returning
  decisions. A subsequent conflicting batch still yields `conflict`, while an
  equivalent retry receives `replayed` and returns the canonical records. The
  retained records pass `verifyArbitrationBatchReplay`.
- **Head isolation and pre-recorder rejection.** Overlapping commits and
  conflicts on one head SHA do not block or alter retained records for an
  unrelated head SHA under the same tenant and run. Batches with foreign
  evidence scope are rejected before invoking the recorder even while another
  attempt is pending.

## Caller contract and boundaries

Callers must treat `incomplete` (`conflict` or `recording_failed`) as an
uncertain or rejected outcome and never as a verdict or publication approval.
After `recording_failed`, the caller may retry with the canonical input so a
recorder that already committed can return `replayed`; a recorder must compare
canonically and serialize commits per `(tenantId, runId, headSha)` scope.

This suite validates only the offline caller/recorder interaction in memory. It
does not implement or prove durable storage, database transactions, network
recovery, authorization, consensus policy, voting rules or review publication.
Those remain governed by the existing storage and policy boundaries.
