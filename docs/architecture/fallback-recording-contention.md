# Fallback recording contention and storage guarantees

`decideRecordedFallbackSubstitution` reads a pinned fallback list revision, evaluates
eligibility against the caller's snapshotted inputs, and then calls
`FallbackReceiptPort.compareAndRecord`. Because the read and the commit are separate
asynchronous steps, two callers sharing the same decision identity can both read the
same pinned list before either attempts to commit.

## Storage guarantees assumed

A production `FallbackReceiptPort` implementation must provide the following guarantees:

1. **Tenant-scoped unique decision identity.** Receipts are keyed uniquely by the full
   tuple `(tenantId, runId, stage, decisionId)`. Two tenants using the same `runId`,
   `stage`, and `decisionId` must be isolated and must never conflict with or observe
   each other's receipts.
2. **Atomic compare-and-record.** Inserting a new receipt or comparing against an
   existing receipt for the same identity must execute atomically (for example via a
   unique constraint with insert-on-conflict and read-back inside a database
   transaction). Separate check-then-insert calls without serialization are insufficient.
3. **Full receipt equality.** Identical-replay detection must compare the entire
   receipt, not only the selected model reference: `tenantId`, `runId`, `stage`,
   `decisionId`, `listPin` (`id` and `version`), `selected` (`modelId` and
   `modelVersion`), `providerFingerprint`, and the ordered `rejected` array with each
   entry's model reference and rejection reason.
4. **Immutable winner.** Once a receipt is committed for an identity, conflicting
   callers must receive `conflict` and must never overwrite the stored winner. The
   composition maps `conflict` to `{ outcome: 'incomplete', reason: 'record_conflict' }`.
5. **Durability before acknowledgement and idempotent retry.** Returning `recorded`
   means the receipt is durably committed. If the commit succeeds but the
   acknowledgement is lost, the caller receives
   `{ outcome: 'incomplete', reason: 'record_unavailable' }`. Repeating the same
   decision from fresh caller state must return `identical` with the same selection,
   provider fingerprint, list pin, and ordered rejections without creating a second
   receipt.
6. **Isolation from caller mutation.** Stored receipts must be cloned or serialized on
   write so subsequent caller mutations cannot alter durable audit evidence.

## What is exercised offline

`packages/model-registry/test/fallback-recording-contention.test.ts` exercises these
scenarios against an in-memory `compareAndRecord` fake with a deliberate barrier so
both callers finish reading the pinned list before either commits:

- Concurrent callers sharing an exact decision identity with different availability
  snapshots produce a single stored winner and an incomplete `record_conflict` caller.
- Concurrent callers sharing an exact decision identity with different independence
  snapshots produce a single stored winner and an incomplete `record_conflict` caller.
- Concurrent callers with identical snapshots store one receipt and return one
  `recorded` result and one `identical` replay.
- A committed record followed by a lost acknowledgement returns `record_unavailable`,
  then replays as `identical` from fresh caller state while rejecting a differing
  retry as `record_conflict`.
- Differing rejection reasons or order under the same selected model and provider
  fingerprint still trigger `record_conflict`.
- Another tenant using the same `runId`, `stage`, and `decisionId` commits
  independently with no cross-tenant conflict.

These tests verify the composition contract only. They do not exercise a real
database, provider API, network fault, or deployment configuration.
