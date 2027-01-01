# JourneyWise double-submit window comparison

`packages/evidence/src/journey-double-submit-window.ts` is an internal offline
comparator supporting CTR-E15-F05 (#495). It compares normalized JourneyWise
state graphs (`before` and `after`) to detect newly reachable second submissions
of a caller-declared operation while an earlier submission of that same
operation remains pending.

## Contract

- Callers declare `operationIds`, `before` and `after` graphs with explicit
  `complete` flags, `starts`, and typed `edges` (`navigation`, `submission`, or
  `completion`).
- Submission edges require an explicit `operationId` and `controlAvailability`
  (`enabled`, `disabled`, or `unknown`).
- Completion edges require an explicit `operationId` and clear pending status
  for that operation regardless of whether `outcome` is `success`, `failure`, or
  omitted.
- Nothing is inferred from button labels, edge identifiers, or state names.
- Traversal uses a bounded breadth-first search over `(state, pending)` pairs
  and follows only transitions whose pending status and control availability are
  known.
- When multiple shortest paths tie in length, the witness path is selected
  deterministically by sorted start state and edge order.
- Incomplete graphs (`complete: false`) and exhausted traversal budgets return
  `status: "inconclusive"` without emitting findings.
- Every result and diagnostic is classified as `model_inferred` with
  `duplicateTransactionConfirmed: false`. No journey is executed and no real
  duplicate transaction is claimed.

## Run locally

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-double-submit-window.test.ts --maxWorkers=1 --reporter=verbose
```

## What remains open

This comparator operates strictly on caller-normalized offline graphs. It does
not perform graph extraction, Tier 0 sandbox wiring, live browser execution,
duplicate transaction verification, or agent evaluation scoring; those remain
open under #495 and related JourneyWise tasks.
