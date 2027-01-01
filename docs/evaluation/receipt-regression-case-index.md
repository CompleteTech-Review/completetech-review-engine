# Receipt regression case index

`receiptRegressionReport` delegates pair case-parity checks to `hasCaseParity`,
which indexes the validated candidate results in a `Map` keyed by `caseId` once
per comparison instead of rescanning the candidate array for every baseline case.

## Complexity

For a pair with `n` baseline cases and `m` candidate cases:

- **Time:** `O(n)` average when `n === m` (`O(1)` early return when run IDs match
  or lengths differ), down from `O(n^2)` with repeated linear scans.
- **Space:** `O(n)` for the per-comparison `Map` index.

## Preserved guarantees

The indexed check preserves the existing `groupedReceiptReport` validation,
distinct run-ID requirement, duplicate `caseId` rejection, valid lowercase
SHA-256 `caseDigest` and `headDigest` checks, exact `expectedFindings` and
`clean` comparisons, policy comparisons, and aggregate report precedence
(`regressed` before `not_comparable` before `passed`). Deleting matched entries
from the index also rejects duplicate baseline `caseId`s if `hasCaseParity` is
called directly outside `groupedReceiptReport`.
