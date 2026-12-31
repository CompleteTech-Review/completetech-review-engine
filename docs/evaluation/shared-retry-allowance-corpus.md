# Shared retry allowance corpus v1

`fixtures/evaluation/shared-retry-allowance-corpus-v1/corpus.json` contains
eight synthetic cases for `assessRetrySharedQuotaFit`. It covers an exact shared
fit, two operations whose retry demand is individually within the allowance but
exceeds it together, a single-attempt operation, zero original calls, an
incompatible window, mismatched membership, missing call evidence, and unsafe
arithmetic. Expected group status, exact member IDs, source identities, and
per-member retry contributions are labeled independently in the corpus. The
attempt bound includes the initial call, so retry demand is calculated from
`totalAttempts − 1`.

The Vitest replay checks the exact case set and labels, then reverses operation
and declared member order to confirm results are order independent. Only
definite excess group IDs enter the one-to-one precision and recall score. The
fixture yields 1 true positive, 0 false positives, and 0 misses (precision
`1.0`, recall `1.0`). A deliberately wrong label yields 0 true positives, 1
false positive, and 1 miss (precision `0`, recall `0`). The four unavailable
cases are reported separately by reason: `incompatible-window`,
`membership-mismatch`, `missing-evidence`, and `unsafe-arithmetic` (one each).

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/shared-retry-allowance-corpus.test.ts --maxWorkers=1
```

These results apply to this synthetic fixture and the offline static assessor.
They do not establish live quota behavior, runtime membership, or a quality
floor.
