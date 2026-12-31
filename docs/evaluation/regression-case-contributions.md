# Receipt regression case contributions

`receiptRegressionCaseContributions(roster, policy)` is an internal companion to
`receiptRegressionReport`. Its `report` field is the existing authoritative report;
the companion does not change the policy, verdict, thresholds, CI enforcement, or
receipt validation.

For each pair whose authoritative comparison is comparable, the companion joins
baseline and candidate results by case ID and returns sorted changed cases. Each
entry carries the baseline and candidate true positive, false positive, and false
negative counts, plus candidate minus baseline changes. Negative and positive values
are both retained, so improvements remain visible beside deteriorations. Totals
include every case and reconcile to the two receipt metric counts. Precision is never
averaged across case percentages.

An unchanged comparable pair has an empty `cases` list and zero count changes. A
missing side, incomplete run, changed head digest, or any other non-comparable
evidence has `caseContributions: null`. The report contains counts and case IDs only;
it omits source text. These offline receipt comparisons do not authenticate receipt
origin, establish live provider behavior, or show whether a count change was caused
by a particular source edit. Trusted input provenance and interpretation remain the
caller's responsibility.
