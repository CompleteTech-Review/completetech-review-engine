# Distinct manifest regression evaluations

`evaluateManifestRegressionMatrix` requires a baseline and candidate receipt with
different run IDs for every changed manifest key. The check applies even when the
agent release and runtime configuration are identical. A candidate receipt that
reuses the baseline run ID is reported as `missing_evidence`; changing its replay
flag or evidence and recomputing the independent receipt binding does not make it a
second evaluation.

The matrix still validates receipt evidence through `groupedReceiptReport` and uses
the existing `comparePrecision` policy unchanged. If any receipt fails grouped
evidence validation, the matrix fails and returns no entries. Equal-run-ID pairs
are isolated as `missing_evidence`; other keys retain their deterministic order and
comparison result in that case.

This is an offline identity check over caller supplied receipts. Distinct run IDs do
not authenticate who created the receipts or prove that separate evaluations were
executed. The caller must establish trusted input provenance. CI enforcement and
regression tolerances remain outside this check.
