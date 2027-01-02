# Dismiss commit, lost acknowledgment, retry, and permission guarantees

The offline test in [`apps/api/test/dismiss-commit-retry-permission.test.ts`](../../apps/api/test/dismiss-commit-retry-permission.test.ts) exercises `recordDismissFeedback` through the real `authorizeReviewCommand` authorization and audit path when a local in-memory recorder commits a dismissal signal and then loses its acknowledgment.

## Scenarios covered

1. **Commit with lost acknowledgment, denied retry, then allowed retry**
   - The first attempt passes authorization and audit, commits the signal to the idempotent in-memory `Map` recorder, and rejects with an error containing the reason. `recordDismissFeedback` returns `{ status: 'unavailable' }` and withholds the reason.
   - Permission is revoked and the exact event is retried. A fresh permission lookup runs for the exact scope and head, audit records `{ operation: 'dismiss', outcome: 'denied' }`, `record` is not called again, and `{ status: 'denied' }` is returned without the reason.
   - Permission returns and the exact event is retried again. A fresh permission lookup runs, audit records `{ operation: 'dismiss', outcome: 'allowed' }`, the recorder accepts the replay idempotently, and the store retains the single original signal instance with the original reason, actor (`github:<actorId>`), finding (`findingId`) and review run (`reviewRunId`). The head is verified on every lookup against the original binding.
2. **Overlapping retries with reversed audit completion and an unrelated event**
   - After a commit with lost acknowledgment, two overlapping retries of the same event pause at `audit` and resolve in reverse order (second before first). Neither calls `record` before its own audit resolves, both perform fresh permission lookups and emit `allowed` audit records, and the original signal remains a single unmodified entry.
   - An unrelated event with its own actor, repository, pull request, head, finding, review run, reason and `idempotencyKey` completes while the retries are suspended and is retained independently without interfering with the original entry.
3. **Mixed overlapping retry outcomes in reverse audit order**
   - One overlapping retry is denied and one is allowed, with the allowed audit finishing before the denied audit. The allowed retry replays idempotently; the denied retry returns `{ status: 'denied' }` without the reason and triggers no additional write.

## Division of guarantees

### Guarantees of `recordDismissFeedback` and `authorizeReviewCommand`

- Snapshots caller-supplied context, binding and event values before awaiting external ports.
- Verifies scope equality (`actorId`, `repositoryId`, `pullRequest`, `head`) between the command context, the published finding binding and the authorization result.
- Performs a fresh permission lookup on every attempt without caching prior decisions across retries.
- Awaits the audit record for each attempt before invoking `record`, and never invokes `record` when authorization is denied, help/unrecognized, invalid or when audit fails.
- Validates the complete `CapturedFeedbackSignal` with `CapturedFeedbackSignalSchema` before calling `record`.
- Withholds the dismissal reason and underlying error messages from returned failure results and audit payloads.

### Guarantees that belong to the recorder

- **Atomic commit before acknowledgment:** once accepted, the signal must remain durably stored even if the acknowledgment is lost or the caller times out.
- **Idempotency keyed by `idempotencyKey`:** replaying the same event (sequentially or concurrently) must retain a single signal without duplicating entries or overwriting the original committed fields.
- **Concurrency safety:** overlapping replays for the same `idempotencyKey` and concurrent writes for unrelated keys must be serialized or isolated safely.
- **Payload conflict handling:** the offline in-memory `Map` recorder keeps the first write silently. A production recorder must define how to detect or reject a conflicting payload that reuses an existing `idempotencyKey`.
- **Head binding continuity:** `CapturedFeedbackSignal` stores `findingId`, `reviewRunId`, `actorId`, `reason`, `occurredAt` and `idempotencyKey`; it does not carry `head`. Any requirement to persist or query the commit `head` alongside the signal belongs to the caller/persistence schema rather than this helper.

## Out of scope

This test and document do not cover durable database persistence, command syntax changes, live GitHub permission lookups, dismissal role policy approval, or reason retention and access policies.
