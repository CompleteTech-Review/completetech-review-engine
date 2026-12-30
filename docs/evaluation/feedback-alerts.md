# Feedback acceptance-drop alerts

`detectFeedbackAcceptanceDrops(request)` in
`packages/evaluation/src/feedback-alerts.ts` connects
[`scoreFeedbackPrecisionSeries`](feedback-precision-series.md) to
[`acceptanceDrop`](acceptance-drop.md) for two distinct RFC 3339 observation
boundaries inside one caller-authorized tenant.

## Tenant boundary and inputs

The caller supplies `tenantId`, `findings`, `signals`, `runs`, exactly two
`boundaries`, and explicit `options` (`tolerance` and `minimumDecisions`).
Every finding and run must carry the matching `tenantId`; mismatches or empty
tenant IDs throw `FeedbackAlertError` before any candidate is produced. Signals
are validated by `scoreFeedbackPrecisionSeries` against the tenant's finding
cohort and run IDs, so signals referencing foreign or unknown findings are
rejected.

## Grouping and affected finding attribution

Series snapshots are grouped by the full `(agentId, preset, provider, model,
modelRevision)` identity and emitted in the scorer's deterministic sort order.
Groups with any missing dimension are ignored by `acceptanceDrop`, and their
finding IDs never appear in other groups' candidates.

For each group whose drop exceeds `tolerance` with both observations meeting
`minimumDecisions`, affected finding IDs are derived by calling
`scoreFeedbackPrecision` on each finding in that group at both observation
boundaries. This reuses the scorer's timing, canonical instant, idempotency,
earliest-receipt redelivery, user-only actor, neutral `override`, `reopen`, and
later-reversal rules. A finding is listed when its verdict moves downward
between the two snapshots:

- `accepted` -> `rejected`
- `undetermined` -> `rejected`
- `accepted` -> `undetermined` (for example, an unbacked `resolve` followed by
  `reopen`)

Unchanged, improved, non-user, neutral, late (after the current boundary), and
reverted-within-window findings are excluded. Exact tolerance equality does not
produce a candidate.

## Scope

This is an offline computation. It does not configure alert thresholds, fetch
production feedback, or deliver notifications. Production ingestion, alert
policy ownership, and notification delivery remain separate.
