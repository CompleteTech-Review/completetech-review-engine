# Spend-stop accounting replay

`apps/worker/test/spend-stop-accounting-replay.test.ts` extends the offline
budget-stop policy replay through customer-facing summary reporting and spend
telemetry accounting. It traces a partially completed review with one observed
usage event and a proposed next turn through:

1. `computeSpendSnapshot` and `detectSpendAnomalies` (`@ctr/core`)
2. `evaluateSpendGate` (`@ctr/core`)
3. `decideWorkflowBudgetStop` (`apps/worker/src/workflow-budget-stop.ts`)
4. `computeAgentDecision`, `deriveWorkflowState` and `mapWorkflowStateToCheck` (`@ctr/core`)
5. `createShipReadySummary` (`@ctr/core`)

## What the replay checks

- When the proposed next turn exceeds `runRemainingMicros`, `dailyRemainingMicros`
  or `monthlyRemainingMicros`, the gate reports `run_cap`, `daily_cap` or
  `monthly_cap` and the local dispatch spy is never invoked.
- Completed advisory and blocking findings remain visible in the stopped result,
  `decision.findingEvaluations` and `ShipReadySummary.blockers`.
- Unfinished required work stays `waiting` in `decideWorkflowBudgetStop`, maps to
  `missing` in `deriveWorkflowState`, and appears in both `summary.blockers` and
  `summary.incomplete` alongside the publication-sanitized
  `Budget exhausted: <reasons>` line (underscores escaped as `\_` by
  `sanitizePublishedText`).
- Unfinished optional work moves to `stopped_budget`, maps to `skipped`, and is
  listed in `summary.incomplete`.
- `mapWorkflowStateToCheck` reports `action_required` and `COMMENT` (never
  `APPROVE`) for both `fail_closed` and `fail_open` when required work is missing.
- `computeSpendSnapshot` keeps observed actual spend (`actualMicros`, attributed
  under `byModel`) distinct from the still-open reserve (`reservedMicros`) and
  committed reservation (`committedMicros`). Replaying a stopped turn leaves the
  snapshot unchanged, confirming no usage event is recorded for skipped work.
- A multi-cap denial reports both `run_cap` and `daily_cap` in order together with
  a retained blocking finding.
- A control at the exact minimum remaining limit (`proposedMaxCostMicros === 200`
  against `monthlyRemainingMicros: 200`) passes the gate, calls the local dispatch
  spy once, keeps `decision.budget` unexhausted, and omits `Budget exhausted` from
  `ShipReadySummary`.

## Boundaries and open items

This replay is strictly offline and uses synthetic headroom, findings and ledger
rows. It does not model refunds, assign unit prices, reserve or settle spend, or
run against Postgres, Temporal or a live model provider.

A headroom snapshot is a point-in-time observation, not durable authorization to
execute a paid call. Runtime enforcement requires a separately reviewed atomic
per-effect claim and dispatch contract. Owner decisions remain open in
`docs/architecture/spend-caps.md` (administrator grants and live cap enforcement
boundary) and `docs/architecture/workflow-budget-stop.md` (fallback versus
incomplete stop and settlement of unused reserved units).
