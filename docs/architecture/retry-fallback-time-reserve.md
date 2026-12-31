# Retry fallback time reserve

`@ctr/evidence` includes an internal offline helper, `assessRetryFallbackTimeReserves`,
that compares caller-normalized retry schedules against a shared request deadline
when a fallback may also require reserved time. It builds on
`assessRetryTimeEnvelopes` in `retry-time-envelope.ts` for primary schedule
validation and worst-case calculation.

## Outcomes

For each policy record, all durations are non-negative safe integers in
milliseconds:

- `fits`: the primary worst-case schedule plus the declared fallback reserve
  is at most `deadlineMs`.
- `primary-exceeds`: the primary schedule already exceeds `deadlineMs` on its
  own, before reserving fallback time. Both `primaryExcessMs` and `excessMs`
  (including any mandatory fallback reserve) are reported.
- `reserve-exceeds`: the primary schedule fits within `deadlineMs`, but leaves
  too little time for the declared mandatory fallback. The result reports
  `firstReserveBreach`: the first 1-indexed attempt whose cumulative primary
  time (including its immediately preceding retry delay) exceeds
  `deadlineMs - fallbackReserveMs`, plus the measured `deficitMs` at that
  attempt and total `excessMs` for the full schedule.
- `unknown`: missing required bounds, missing source or fallback policy, an
  inconsistent retry delay count (`retryDelayBoundsMs.length !== totalAttempts - 1`),
  or unsafe integer arithmetic.

When `fallback.mode` is `skipped` (explicit terminal policy), `fallbackReserveMs`
is `0` and `fallback.maxDurationMs` is not required.

## Provenance and validation

- Inputs are bounded (`<= 1000` policies and `<= 1000` delay entries per policy).
  Malformed structures, invalid source references, or unknown fallback modes
  throw `invalid normalized input`.
- Output is deterministic and preserves input order. Source objects are cloned.
- `evidenceLevel: 'static_tool'` is assigned only when the input satisfies the
  existing source provenance requirement (`policy.source` is present and valid).
  When `policy.source` is missing, the check returns `unknown` with
  `reason: 'missing-evidence'` and omits `evidenceLevel`.

## Input assumptions and limits

- This is an internal helper; package exports, execution, UI, and policy are
  unchanged.
- The caller must bind normalized source identities, retry bounds, capped delay
  maxima, and fallback declarations to the reviewed snapshot.
- The helper does not choose deadlines, change retry dispatch, infer delay
  bounds, or estimate success probabilities.
- Results describe static worst-case arithmetic only; they do not claim runtime
  behavior, tests, drills, or load tests ran.
