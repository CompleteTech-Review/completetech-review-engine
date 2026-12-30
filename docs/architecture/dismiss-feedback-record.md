# Dismiss command feedback recording composition

The internal `recordDismissFeedback` helper composes `authorizeReviewCommand` and `CapturedFeedbackSignalSchema` for offline use. It accepts an unparsed command input, a verified command context, a trusted binding for one published finding and review run, a stable event identity, and injected permission, audit and recording ports.

## Trust assumptions

- The caller must independently authenticate the actor, repository, pull request and current head, and set `verified: true` only for that trusted binding.
- The caller must resolve the single published finding (`findingId`) and review run (`reviewRunId`) from authoritative state and repeat the exact `actorId`, `repositoryId`, `pullRequest` and `head` scope on the binding.
- The caller must supply a stable `idempotencyKey` and `occurredAt` timestamp for the triggering event so replays present the same signal identity to the recording sink.
- The permission lookup port must return live permission evidence matching the exact actor, repository, pull request, current head and `dismiss` operation. This module assigns no role policy.
- No live HTTP route, webhook wiring, role assignment, retention policy or database write is included here.

## Boundaries and failure handling

- Context, binding and event fields are snapshotted before awaiting any injected port so later mutations cannot alter the recorded signal.
- If the binding scope does not match the command context, `recordDismissFeedback` returns `denied` without calling lookup, audit or record.
- `authorizeReviewCommand` runs first. Missing or blank reasons and malformed inputs return the constant help text without lookup or recording; denied or unavailable decisions stop before recording.
- Only an authorized `dismiss` command whose authorized scope still matches the finding binding proceeds to signal construction; non-dismiss commands (`review`, `full`, `override`) return `denied` without recording.
- The complete signal (`kind: 'dismiss'`, `source: 'command'`, `actorType: 'user'`, `actorId: 'github:<actorId>'`, parsed `reason`, `findingId`, `reviewRunId`, `occurredAt`, `idempotencyKey`) is validated with `CapturedFeedbackSignalSchema.safeParse` before invoking the recording sink. Validation failures return `invalid_signal` without throwing or calling the sink.
- Audit records never receive the reason, scope or error details. Failed lookup, audit or recording calls return `unavailable` and omit the reason and underlying error message from diagnostics.

## Remaining owner decisions and live work

Offline tests use injected fakes and a local `Map`-backed sink to verify attributed reason retention, idempotent replay, wrong head, mismatched binding scope, denied operations, non-dismiss commands, missing reason, audit failure, recording failure, invalid signals and snapshot isolation. Production work still requires an approved dismissal role policy, a reason retention and access policy, live command ingress and finding binding, a durable audit sink, durable idempotent feedback persistence, and end-to-end verification.
