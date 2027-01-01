# Evaluation scorer label-index parity

`scoreEvaluationCase` previously allocated an `unmatched` index set and expanded
it with `[...unmatched].find(...)` for every validated actual finding. With up to
1,000 expected labels and 10,000 findings, that performed quadratic linear scans
and repeated array allocations on every scored case.

The scorer now reuses the `expectedIdentities` set already constructed during
expected-label validation. Each label identity is the JSON-serialized tuple
`[file, severity, title, line ?? null]`, which uniquely encodes string fields
containing delimiters as well as optional positive-integer line numbers. After
conflicting blocking decisions for matched identities are rejected, each
validated finding consumes at most one expected label with
`expectedIdentities.delete(identity)`. Any remaining entries give
`falseNegatives` via `expectedIdentities.size`.

This changes only the internal matching structure:

- Exact `file`, `severity`, `title` and optional `line` matching is unchanged.
- Duplicate actual findings still count as false positives and
  `blockingFalsePositives` when blocking.
- Duplicate expected labels, conflicting blocking decisions for a matched label,
  document digests and all `EvaluationScoreError` checks are unchanged.
- Metric definitions, schemas, thresholds and `aggregateEvaluationScores` are
  unchanged.

`packages/evaluation/test/score-label-index-parity.test.ts` checks parity
against an independent field-by-field matcher across permutations,
delimiter-containing titles, missing lines, clean cases, repeated misses, a
deterministic large batch within the 128 KiB canonical document limit, and
pooled metrics from `aggregateEvaluationScores`.
