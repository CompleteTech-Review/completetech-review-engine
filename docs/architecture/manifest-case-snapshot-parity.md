# Manifest case snapshot parity

`evaluateManifestRegressionMatrix` now requires comparable per-case snapshot evidence
before calling `comparePrecision` for a changed manifest key. Previously,
`comparePrecision` checked corpus identity (`corpusDigest`) and configuration
identity, which did not guarantee that both receipts evaluated identical case
snapshots.

Following `tool-update-evaluation.ts`, the matrix matches completed case results by
`caseId` regardless of result order and requires:

- non-empty unique case inventories on both receipts (duplicate `caseId` values in a
  single receipt are also rejected by `groupedReceiptReport`),
- `status === 'completed'` and valid lowercase 64-character hex `caseDigest` and
  `headDigest` values,
- identical `caseDigest`, `headDigest`, `clean` classification, and `expectedFindings`
  for every matched `caseId`,
- no missing, extra, or substituted cases.

Different predictions (`truePositives`, `falsePositives`, `falseNegatives`,
`actualFindings`, `inlineComments`, latency, tokens) and different `resultDigest`
values are not treated as changed input as long as the snapshot fields match.

When a receipt pair fails snapshot parity, that key is reported as `not_comparable`
with `comparison: null` while other valid keys in the same matrix retain their
comparison status and the overall matrix returns `failed`. Distinct run ID checks
(`missing_evidence`), `groupedReceiptReport` validation, policy tolerance via
`comparePrecision`, CI configuration, and public receipt shapes are unchanged.

This is an offline check over caller-supplied receipts. Matching snapshot fields do
not authenticate who produced the receipts; callers remain responsible for trusted
input provenance. Regression tolerance values and CI gate enforcement remain open
owner decisions under #787.
