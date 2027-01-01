# Retry rounding budget evaluation note

`assessRetryRoundingBudgets` (`packages/evidence/src/retry-rounding-budget.ts`)
is an offline `static_tool` calculation that checks whether scheduler tick
rounding causes an otherwise fitting deterministic retry sequence to exceed an
explicit deadline.

## Method and bounds

- Reuses `RetrySource` locations (`repository`, `revision`, `path`, `line`) and
  the `totalAttempts` convention (including the initial attempt, with
  `totalAttempts` attempt durations and `totalAttempts - 1` inter-attempt
  requested delays).
- Rounds each caller-supplied integer delay independently to the next integer
  multiple of `timer.resolutionMs` when `timer.roundingBehavior` is explicitly
  declared as `'round-up'` (zero stays zero; exact multiples add zero overhead).
- Computes cumulative nominal and scheduled completion times with exact `BigInt`
  intermediates and marks any rounded delay or cumulative total exceeding
  `Number.MAX_SAFE_INTEGER` as `status: 'unknown'` with reason
  `'unsafe-arithmetic'`.
- Distinguishes:
  - `'fits'`: nominal and scheduled totals are both `<= deadlineMs` (exact
    deadline equality fits),
  - `'exceeds-after-rounding'`: `nominalTotalMs <= deadlineMs` and
    `scheduledTotalMs > deadlineMs`, identifying `firstExceedingAttempt` (1-based)
    with its requested/scheduled delay, nominal/scheduled completion, cumulative
    rounding overhead, and deadline excess,
  - `'already-exceeds'`: `nominalTotalMs > deadlineMs` before rounding
    (identifying `firstNominalExceedingAttempt`, without attributing the overrun
    to rounding), and
  - `'unknown'`: missing evidence (`'missing-evidence'`), mismatched attempt or
    delay lengths (`'inconsistent-attempt-count'`), omitted or non-`round-up`
    timer semantics (`'missing-timer-semantics'`), or integer overflow
    (`'unsafe-arithmetic'`).
- Input bounds: at most 1,000 policies per call, at most 1,000 attempts per
  policy, at most 10,000 total attempt entries per call, dense arrays, validated
  identifiers and source paths (at most 512 characters, no traversal or absolute
  paths), and no input mutation.

## Local corpus replay

`fixtures/evaluation/retry-rounding-budget-v1/corpus.json` contains 13
synthetic, independently labeled cases:

- **4 defect cases (`exceeds-after-rounding`)**: repeated sub-tick delays
  pushing attempt 4 of 5 over the deadline (`repeated-sub-tick-overrun`), exact
  nominal deadline equality broken by rounding
  (`nominal-deadline-tie-broken-by-rounding`), zero delay combined with sub-tick
  delays (`mixed-zero-and-sub-tick-overrun`), and large safe-integer totals at
  the `5e12` ms scale (`large-safe-totals-rounding-overrun`).
- **5 clean cases**: exact tick multiples (`exact-multiples-fit`), zero delays
  (`zero-delays-fit`), exact scheduled deadline equality after rounding
  (`exact-deadline-equality-after-rounding`), deadline already exceeded before
  rounding (`already-exceeds-before-rounding`), and single attempt with no
  retries (`single-attempt-no-delays`).
- **4 unknown cases (scored separately)**: omitted timer configuration
  (`missing-timer-semantics`), explicitly `'unknown'` rounding behavior
  (`undeclared-rounding-behavior`), inconsistent attempt/delay counts
  (`inconsistent-attempt-count`), and cumulative overflow past
  `Number.MAX_SAFE_INTEGER` (`unsafe-arithmetic-overflow`).

Precision and recall are scored one to one by exact defect witness (`policyId`,
`source`, `firstExceedingAttempt` number/nominal/scheduled/excess, sequence
totals, rounding overhead, scheduled excess, and `evidenceLevel`). Unknown cases
are tracked separately by reason and excluded from precision/recall.

Observed local replay results:

- Confirmed rounding-caused defects: 4 true positives, 0 false positives, 0
  misses (precision `1.0`, recall `1.0`).
- Clean cases: 5 clean cases, 0 false positives.
- Unknown cases (separate): 4 total (`missing-timer-semantics`: 2,
  `inconsistent-attempt-count`: 1, `unsafe-arithmetic`: 1).
- Reversing policy order yields identical per-policy results and scores;
  negative controls verify that mutating an expected witness field, dropping a
  defect, or emitting a spurious witness lowers precision or recall.

## Replay command

Run from the repository root with Node 24 and workspace dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-rounding-budget.test.ts --maxWorkers=1
```

## Limits

- Offline `static_tool` arithmetic over caller-normalized deterministic policies
  only. It does not parse source files, execute code, read live clocks, model
  jitter, or assume OS/runtime timer tick resolutions.
- The local corpus is strictly synthetic. It does not modify external evaluation
  corpora (`completetech-review-evals`), runtime package exports in
  `packages/evidence/src/index.ts`, or CI/release quality floors.
- Establishing external evaluation corpora, release quality floors, regression
  gates, and runtime specialist wiring remain open owner decisions.
