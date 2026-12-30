# Discipline corpus metrics v1

`disciplineCorpusMetrics` in `packages/evaluation/src/discipline-corpus-metrics.ts`
accepts a versioned corpus identity, trusted case-to-discipline assignments and
the existing completed `EvaluationCaseResult` records. The caller supplies the
assignments independently; this function does not infer labels from findings or
results. The corpus identity (`id`, `revision` and SHA-256 digest) is retained in
the output so reports remain attributable to the corpus version they describe.

Every assigned case must have exactly one result, and every result must have
exactly one assignment. Duplicate assignments, duplicate results, unknown case
references, missing results, invalid corpus identity and incomplete or invalid
scored results are rejected. The input is bounded to 32 cases, matching the
evaluation scorer. Disciplines are emitted in stable name order.

Assignments are grouped before calling `aggregateEvaluationScores`, so each
precision, recall, false-positive count and clean-case false-block rate is
calculated only from that discipline's cases. Precision is true positives divided
by true plus false positives. Recall is true positives divided by true plus false
negatives. A clean case with a spurious finding counts as a false positive; it
counts as a false block only when its existing `falseBlock` result is true. A
zero denominator produces `null`, following existing scoring semantics. No
finding matching, case scoring, receipt calculation or receipt schema changes.

The test uses independently calculated totals across differently sized groups:
the API group has TP 2, FP 1 and FN 1 (precision and recall 2/3); the web group
has TP 0, FP 1 and FN 1 (precision and recall 0), with two clean cases and one
false block (false-block rate 1/2). It also checks undefined denominators and
duplicate or unknown case references.

This is offline aggregation of caller-provided trusted labels and existing
scored results. The function does not authenticate the corpus digest or the
assignment source, discover disciplines, mine PRs, use external datasets, or
select evaluation targets. The caller must establish those trust and selection
decisions.
