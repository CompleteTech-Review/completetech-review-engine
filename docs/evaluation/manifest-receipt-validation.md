# Manifest matrix receipt validation

`evaluateManifestRegressionMatrix` validates every baseline and candidate
recorded-reference receipt with the same checks as `groupedReceiptReport` before
evaluating any pair. Receipt evidence digests are checked against retained case
results, completed metrics are recomputed from those results, and one run ID
cannot identify conflicting receipt contents. The receipt validator counts an
identical receipt once, but each manifest matrix pair must use distinct run IDs;
a pair that reuses one run ID is reported as `missing_evidence`. Results are
sorted by case ID for the evidence digest, so a valid permutation of case order
remains valid.

The independent matrix binding still has to match the canonical digest of each
receipt, but that outer match alone is insufficient: a caller that rebuilds an
outer binding around corrupt inner evidence still fails recorded-receipt
validation. Empty completed results cannot stand in for scored evidence because
their recomputed aggregates must match the recorded completed metrics.

Validation is offline and bounded. The matrix accepts at most 1,000 changed keys
and sends at most 2,000 receipts to `groupedReceiptReport`, whose input limit is
10,000. The report performs no network or database access. These checks establish
internal consistency for caller-supplied evidence; they do not authenticate its
source or prove that an agent executed.

This change does not select regression tolerances or alter CI enforcement.
Tolerance values and required-check settings remain owner-controlled decisions.
