# Precision policy boundary replay

`packages/evaluation/test/precision-policy-boundary-replay.test.ts` replays small,
deterministic recorded receipt pairs across `comparePrecision` and
`receiptRegressionReport` at boundaries where IEEE-754 floating-point subtraction
produces a different release decision from exact rational arithmetic.

## Exact comparison oracle

Each fixture specifies baseline and candidate true/false positive counts with different
prediction denominators (`tp + fp`) and an explicit rational tolerance `[numerator,
denominator]`. Expected decisions are derived independently using integer cross
multiplication:

```text
decline = baselineTp * candidateDen - candidateTp * baselineDen
regressed iff decline * toleranceDenominator > toleranceNumerator * candidateDen * baselineDen
```

When either denominator is zero, the expected decision is `not_comparable`. Every
receipt satisfies case-record consistency (`expectedFindings = tp + fn`,
`actualFindings = tp + fp`, `clean = expectedFindings === 0`, valid SHA-256 digests,
and matching `aggregateEvaluationScores` metrics).

## Covered cases

- **Floating-point flip boundaries**:
  - `4/5` vs `7/10` at tolerance `0.1` (`1/10`): exact equality (`passed`), where
    `0.8 - 0.7 = 0.10000000000000009 > 0.1` would falsely regress.
  - `1/3` vs `1/6` at `0.16666666666666666`: exact decline `1/6` exceeds the decimal
    tolerance (`regressed`), where float subtraction ties.
  - `2/3` vs `1/2` at `0.16666666666666666`: exact decline `1/6` exceeds the decimal
    tolerance (`regressed`), where float subtraction falls below it.
  - `5/6` vs `2/3` at `0.16666666666666669`: exact decline `1/6` is within tolerance
    (`passed`), where float subtraction exceeds it.
  - `4/5` vs `5/7` at `0.08571428571428572`: exact decline `3/35` is within tolerance
    (`passed`), where float subtraction exceeds it.
- **Tiny exponent-form tolerance (`1e-7`)**: verifies decimal expansion of exponent
  notation (`1 / 10^7`) on equal repeating ratios, improvements, narrow declines, and
  undefined precision.
- **Boundary sweep**: replays equality, either side of equality, improvements,
  repeating ratios, and undefined precision across multiple versioned policies (`0`,
  `1e-7`, `0.1`, `0.16666666666666666`, `0.16666666666666669`).
- **Masked narrow decline**: verifies that a single regressed identity fails the
  roster even when strong improvements on other identities would raise pooled precision.
- **Sorting, precedence, and permutation invariance**: verifies lexicographically
  sorted identity outputs, aggregate precedence (`regressed` > `not_comparable` >
  `passed`, empty roster -> `not_comparable`), and identical reports across roster
  permutations.

## Scope and limits

These tests are offline and leave production behavior, tolerance defaults, and CI
configuration unchanged. Choosing production regression tolerances and wiring the
gate as a required CI check remain open owner decisions.
