# Budget stop presentation matrix

`apps/worker/test/budget-stop-presentation-matrix.test.ts` extends the single-bound
budget replay in `apps/worker/test/budget-stop-policy-replay.test.ts` across the full
offline projection chain:

1. `evaluateSpendGate`
2. `decideWorkflowBudgetStop`
3. `computeAgentDecision`
4. `deriveWorkflowState`
5. `mapWorkflowStateToCheck`
6. `createShipReadySummary`

## Matrix covered

The suite isolates each configured cap bound (`run_cap`, `daily_cap`, `monthly_cap`)
and then exhausts multiple bounds simultaneously (`run_cap` + `daily_cap`,
`run_cap` + `daily_cap` + `monthly_cap`, and `reservation_exhausted` + `run_cap` +
`daily_cap` + `monthly_cap`). Each bound configuration is replayed across three stage
and finding topologies:

- **Completed advisory + pending optional stage**: `decideWorkflowBudgetStop` returns
  `budget_stopped` with `completeness: 'complete'` (stage snapshot only), marks the
  optional stage `stopped_budget`, and retains the advisory finding. The core
  decision and workflow state remain `incomplete`, `fail_closed` maps to
  `action_required`, `fail_open` and `fail_closed_for_mandatory` may return
  `success` for the optional-only stop, and `reviewEvent` stays `COMMENT` (never
  `APPROVE`).
- **Completed advisory + missing required stage + pending optional stage**: the
  missing required stage remains `waiting` and maps to `missing`. In
  `deriveWorkflowState`, missing required work takes precedence over budget
  exhaustion when selecting `workflow.reasons` and `summary.narrative`. The summary
  still retains `Budget exhausted: ...` in both `blockers` and `incomplete`, and
  keeps `coverage` sorted and accurate. All failure modes resolve to
  `fail_closed` / `action_required` / `COMMENT`.
- **Completed advisory + existing blocker + pending optional stage**: both finding
  identities are retained in stage order. `computeAgentDecision` returns `blocking`
  with the budget reason ordered before the blocker reason. `deriveWorkflowState`
  returns `incomplete`, and `blockingFindingPresent: true` keeps every check failure
  mode at `action_required` / `COMMENT` / `blocking: true`. The summary retains both
  the exhausted budget and the blocker finding ID in `blockers`.

An additional combined case exercises missing required work, an existing blocker,
and all four spend bounds simultaneously.

## Controls

- **Exact-cost control**: spending equal to the tightest bound allows the gate,
  keeps pending stages `waiting`, avoids budget exhaustion, and produces
  `approved_with_notes` (with optional pending work and advisory) or `approved`
  (when all required work is complete with no findings). Zero-cost calls against
  zero remaining headroom follow the same rule.
- **Unset-bound control**: `null` bounds for run, daily, or monthly caps are ignored
  when computing `remainingMicros` and stop reasons.
- **Closed-reservation control**: a non-`reserved` status fails with
  `reservation_closed` even at zero cost and remains non-approving.

## What this proves and what stays open

This matrix proves offline presentation fidelity across the existing pure helpers:

- Exhaustion reasons remain in fixed order: `reservation_exhausted`, `run_cap`,
  `daily_cap`, `monthly_cap`. Raw policy outputs keep the unescaped identifiers;
  `createShipReadySummary` passes rendered budget text through
  `sanitizePublishedText(..., { singleLine: true })` (escaping underscores as `\_`).
- Completed finding identities are preserved through stop projection, decision
  evaluation, and summary blocker lists.
- Incomplete coverage is accurately represented in `summary.coverage` and
  `summary.incomplete`, and hidden reasons remain visible in `summary.blockers` and
  `summary.incomplete` even when another state or reason takes precedence in
  `workflow.reasons` and `summary.narrative`.
- Exhaustion never yields an `APPROVE` review event across `fail_closed`,
  `fail_open`, or `fail_closed_for_mandatory`.
- Inputs are not mutated during projection.

It does **not** touch or establish live spend authority, atomic reservation claims,
concurrent ledger mutations, durable replay, Temporal orchestration, GitHub
publication, or production cap defaults. Those remain separate runtime work and
owner decisions (`#455`, `#469`).
