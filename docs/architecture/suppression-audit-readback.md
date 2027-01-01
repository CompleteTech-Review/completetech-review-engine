# Suppression audit readback verification

`packages/core/src/suppression-audit-readback.ts` adds a pure verification wrapper
around `createLearnedSuppression` and `matchLearnedSuppression` for callers that
hold a separately supplied audit and feedback inventory.

## What it checks

1. Validates the rule via `createLearnedSuppression`, the candidate scope, the
   millisecond-precision evaluation timestamp, and the inventory schemas.
2. Requires exactly one audit event with the rule's `auditEventId` (rejecting
   missing or duplicate event IDs).
3. Verifies the audit event matches the rule's `tenantId`, `repositoryId`,
   `agentId`, `fingerprint`, `findingId`, `reviewRunId`, `feedbackIdempotencyKey`,
   authorized interval (`startsAt`, `expiresAt`), and revocation state. If the
   audit event records a revocation that the rule snapshot omits, the audit
   revocation is enforced. Conflicting revocation times or a rule revocation absent
   from the audit event fail as `audit_inconsistent`.
4. Requires exactly one independently attributed feedback record with the rule's
   `idempotencyKey` (rejecting missing or duplicate keys), verifies rejected
   polarity, matching scope (`tenantId`, `repositoryId`, `agentId`, `fingerprint`),
   and matching signal fields including `findingId`, `reviewRunId`, `kind`,
   `source`, `actorType`, `actorId`, `reason`, and millisecond-precision `occurredAt`.
5. Calls `matchLearnedSuppression` with the verified record and candidate scope.

## Outcomes

Only an active verified match returns `{ status: 'active', active: true, auditEventId }`.
All other outcomes return `{ active: false, auditEventId: null }` with a distinct
status separating evidence failures (`audit_missing`, `audit_ambiguous`,
`audit_inconsistent`, `feedback_missing`, `feedback_ambiguous`,
`feedback_inconsistent`) from valid rule outcomes (`scope_mismatch`,
`not_yet_active`, `revoked`, `expired`).

## Non-goals and limits

This helper is strictly offline and pure. It does not select an expiry duration,
create learning policy automatically, suppress published findings, authenticate
callers, or read or write a database.
