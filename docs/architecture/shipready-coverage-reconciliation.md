# ShipReady coverage reconciliation

`packages/core/test/shipready-coverage-reconciliation.test.ts` exercises the full offline path from
`computeAgentDecision` through `deriveWorkflowState` to `createShipReadySummary` when multiple
specialists, tools, findings, votes, and budget limits report problems at the same time.

## Narrative precedence vs. complete coverage

`deriveWorkflowState` selects one winning fail-closed reason group for `state` and `reasons`.
`createShipReadySummary` renders only that winning group in `narrative`:

1. Failed required specialists (`failed`, `blocking: true`, `requiresHuman: false`)
2. Missing or skipped required specialists (`incomplete`, `blocking: true`, `requiresHuman: true`)
3. Failed required tools (`failed`, `blocking: true`, `requiresHuman: false`)
4. Missing or skipped required tools (`incomplete`, `blocking: true`, `requiresHuman: true`)
5. Exhausted budget (`incomplete`, `blocking: true`, `requiresHuman: true`)
6. Blocking findings (`changes_requested`, `blocking: true`, `requiresHuman: false`)
7. Explicit human review request (`human_review`, `blocking: true`, `requiresHuman: true`)
8. Disagreeing model votes (`disputed`, `blocking: true`, `requiresHuman: true`)
9. Advisory findings, notes, or abstentions (`approved_with_notes`, `blocking: false`,
   `requiresHuman: false`)
10. Clean run (`approved`, `blocking: false`, `requiresHuman: false`)

Because `narrative` explains only the winning group, lower-precedence problems never appear there
even when they coexist in the same run. Complete coverage is instead carried by the separate
summary fields:

- `blockers`: exhausted budget (if any), all blocking findings, all blocking required tools, and
  all blocking required specialists. Optional tools and optional specialists are excluded.
- `incomplete`: all non-passed tools (required and optional), all non-completed specialists
  (required and optional), and an exhausted budget (if any).
- `coverage`: every reported specialist (plus any absent member of `requiredSpecialists`, recorded
  as `required: true` and `status: 'missing'`), in codepoint order, with its effective `required`
  flag and `status`. A specialist supplied with `required: false` that also appears in
  `requiredSpecialists` is promoted to `required: true`.

The `budget exhausted: ...` reason uses lowercase in `narrative` (from `deriveWorkflowState`) and
`Budget exhausted: ...` in `blockers` and `incomplete` (from `createShipReadySummary`).

## Scope and regression guarantees

The suite verifies that:

- Every mixed-outcome row parses cleanly with `ShipReadySummarySchema` and leaves `state`,
  `blocking`, and `requiresHuman` unchanged from `deriveWorkflowState`.
- Reversing `findings`, `mandatoryTools`, `votes`, `specialists`, and `requiredSpecialists` yields
  identical decisions, workflow states, and summaries.
- Untrusted names containing markup, mentions, and Markdown fences are sanitized via
  `sanitizePublishedText(..., { singleLine: true })` without dropping entries or altering
  `state`, `blocking`, `requiresHuman`, `required`, or `status`.
- Neither `decision` nor `workflow` is mutated by `createShipReadySummary`.

This is a regression suite over current policy only. It does not change vote semantics, GitHub
check publication, or live readiness evidence.
