# Scoping rubric release breakdown

`compareScopingRubricReleaseBreakdown` wraps `compareScopingReleases` and returns its
aggregate comparison and decision unchanged as `comparison`. Alongside it, the report
breaks down baseline and candidate requirement coverage and contradiction detection by
the corpus's answer `rubric` labels.

## Case-local attribution and deduplication

Answer IDs (such as `a1` or `a3`) are local to each scoping case and may be reused
across cases. For every requirement and contradiction, `answerIds` are resolved only
against that case's `answers` list. If a requirement or contradiction references an
answer ID that is missing from its case (or whose `rubric` label is empty), the
helper throws `Missing scoping answer evidence`.

Each item is counted **at most once per contributing rubric**, even when multiple
supporting answers for that item share the same rubric label.

## Denominators and cross-rubric overlap

- For a rubric's `requirements` entry, `expected` is the number of distinct
  `(caseId, requirementId)` items that have at least one supporting answer labeled with
  that rubric. `baseline.score` and `candidate.score` divide their covered count by
  `expected` (or return `null` when `expected` is `0` or that side is incomplete).
- For a rubric's `contradictions` entry, `expected` is the number of distinct
  `(caseId, contradictionId)` items that have at least one supporting answer labeled
  with that rubric. `baseline.score` and `candidate.score` divide their caught count by
  `expected` (or return `null` when `expected` is `0` or that side is incomplete).
- `sharedExpected` counts how many items in that rubric's denominator also draw
  supporting answers from at least one other rubric.
- `overlap` reports `overlappingRequirementCount`, `overlappingContradictionCount`,
  the summed rubric denominators (`rubricRequirementSubtotalSum` and
  `rubricContradictionSubtotalSum`), the global expected counts
  (`globalRequirementExpected` and `globalContradictionExpected`), and `hasOverlap`.

Because one requirement or contradiction can contribute to multiple rubrics, **rubric
subtotals must never be summed as global results**. Use `comparison.metrics` for the
global release totals and gate decision.

## Incomplete interviews and case-level rounds

When a case is incomplete on either the baseline or candidate replay, every rubric
touched by that case reports `{ count: null, score: null }` for the incomplete side
and `change: null`. Complete sides and unaffected rubrics retain their measured counts
and scores.

Interview completion rounds are kept at case level in `caseRounds` (ordered to match
the loaded corpus) and are never split across rubrics.

## Policy scope

This helper is an offline explanation layer only. It does not choose or modify
tolerance thresholds, does not alter `compareScopingReleases` decisions, and does not
change CI gate policy.
