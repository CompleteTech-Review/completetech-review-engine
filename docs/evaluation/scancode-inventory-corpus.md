# ScanCode inventory reconciliation corpus v1

`fixtures/evaluation/scancode-inventory-corpus-v1/corpus.json` contains four
fictional, independently labeled cases for
`reconcileScanCodeLicenseInventory`. The labels specify exact reviewed package
coverage, status, normalized expression, and normalized tree. They are authored
from the synthetic inputs and asserted independently against the helper output.

The corpus covers two versions of one package, a recognized compound SPDX
expression with an exception, conflicting scan rows, missing reviewed coverage,
an extra scan row, an unknown exception, and a corrected report. The corrected
report also puts an extra row first so package attribution can be compared after
reversing scan row order. Exact `(name, version)` attribution is retained.

Run the focused suite with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/scancode-inventory-corpus.test.ts --maxWorkers=1
```

Normalized observations are matched one to one by exact package identity,
normalized expression, and tree. The labeled set currently has 4 true positives,
0 false positives, and 0 false negatives: precision 1 and recall 1. The test
changes a normalized label and confirms the observation becomes one extra and one
miss, while the exact label assertion also fails. Unavailable reviewed outcomes
are reported separately: 1 unknown, 0 unsupported, 1 conflict, and 2 missing.
An extra scan row is counted as unmatched and cannot supply a missing reviewed
version. Normalized trees and failure statuses are checked as distinct fields.

This is an offline fixture evaluation of a caller-decoded reconciler. It does not
run ScanCode, verify provenance, decide license approval, use external scanners,
set a quality floor, or define CI policy. Those remain outside this corpus.
