# RaceWatch lock condition notify cardinality check

`compareLockConditionNotifyCardinality` is an internal, offline Tier 0 helper
for RaceWatch. It compares caller-confirmed condition wait cohorts across
complete `before` and `after` notification sequences. It does not parse source
code, execute concurrent customer code, invoke external tools, or claim that a
deadlock actually occurred.

## Input contract

- `cohorts`: caller-confirmed wait cohorts with a unique `cohortId`, canonical
  `conditionId`, non-empty unique `waiterIds`, `predicateTrueForAll`, and
  `noNewWaiters`.
- `before` / `after`: notification sequences with a `complete` flag and ordered
  events. Each event supplies a `siteId`, `cohortId`, `conditionId` (matching
  the cohort's declared condition), strict per-cohort `order`, `kind`
  (`broadcast`, `single`, or `unknown`), and a relative source `location`.

Inputs are validated and bounded (200 cohorts, 256 waiters per cohort, 256
events per cohort, 2,000 events per sequence, IDs up to 256 characters, and
relative slash-separated paths up to 1,024 characters). Invalid or conflicting
inputs throw `NormalizationError('invalid_input')`.

## Comparison semantics

- Cohorts are evaluated independently and strictly matched to their declared
  `conditionId`; events for one condition never affect another.
- If either sequence has `complete: false`, the check returns `inconclusive`
  with reason `incomplete-sequence` and no findings.
- If a cohort has `predicateTrueForAll: false` or `noNewWaiters: false`, that
  cohort is reported as `inconclusive` with reason `incomplete-cohort`.
- If any event for a cohort has `kind: 'unknown'`, that cohort is reported as
  `inconclusive` with reason `ambiguous-wake-semantics`.
- A finding (`broadcast-replaced-with-insufficient-singles`) is emitted only
  when `before` contains a `broadcast`, `after` contains no `broadcast` before
  the declared end of the sequence, and the number of `single` notifications in
  `after` is strictly less than the cohort's waiter count.
- Multiple `single` notifications totaling at least the waiter count, a single
  notification for a one-waiter cohort, and a later `broadcast` in `after` do
  not produce findings.
- Uncovered count (`waiterCount - afterSingleCount`) is attributed to the
  condition and the first `after` notification source site (or the replaced
  `before` broadcast site when `after` has no notifications).

## Output, limitations, and rollback

Results are deterministic, recursively frozen, bounded to 200 findings and 200
inconclusive entries (with `truncated: true` and `output-truncated` when
capped), and labeled `evidenceLevel: 'model_inferred'`.

Limitations: this check relies entirely on caller-supplied, normalized cohort
and sequence data. It cannot verify whether the caller's predicate, waiter set,
or event completeness assumptions hold in real code, does not model spurious
wakeups, timed waits, or lost-wakeup interleavings, and never establishes that
a runtime deadlock or hang occurred.

Rollback: this module is internal and not exported from `packages/evidence` or
registered as a tool. Revert the commit adding the module, test, architecture
note, and changeset to remove it cleanly with no runtime impact.
