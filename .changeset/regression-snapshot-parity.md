---
'@ctr/evaluation': patch
---

Require matching valid lowercase SHA-256 `caseDigest` and `headDigest` pins by case ID
in `receiptRegressionReport` before comparing precision, while allowing `resultDigest`
to vary with model outputs. Mark mismatched or missing pins as `not_comparable`.
