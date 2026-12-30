# Distinct manifest regression evaluations

`evaluateManifestRegressionMatrix` requires a baseline and candidate receipt with
different run IDs for every changed manifest key. The check applies even when the
agent release and runtime configuration are identical. A candidate receipt that
reuses the baseline run ID is reported as `missing_evidence`; changing its replay
flag or evidence and recomputing the independent receipt binding does not make it a
second evaluation.

The matrix still validates receipt evidence through `groupedReceiptReport` and uses
the existing `comparePrecision` policy unchanged. An invalid pair affects its own
entry, while other keys retain their deterministic key order and comparison result.

This is an offline identity check over caller supplied receipts. Distinct run IDs do
not authenticate who created the receipts or prove that separate evaluations were
executed. The caller must establish trusted input provenance. CI enforcement and
regression tolerances remain outside this check.
