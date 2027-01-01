# Paired quality exclusion impact

`presetPairedQualityShiftReport` wraps `presetPairedQualityShift` and adds an
internal count account for each selected versioned group. It reports matched
counts, excluded counts grouped by the existing exclusion reasons, unmapped
counts, and the full versioned group totals. Each section includes completed
cases, true positives, false positives, false negatives, precision, and recall.
Precision and recall use summed counts; a zero denominator is `null`.

For each side, matched plus all excluded reason buckets plus unmapped equals the
full group's completed cases and TP, FP, and FN counts. An ambiguous PR may have
more than one run on a side, so its exclusion bucket sums the per-PR counts from
every run membership. Those counts remain excluded from the paired comparison.
Unmapped cases are kept separate because they have no PR identity. Repository
matching uses the existing trimmed, case-insensitive normalization, and the
helper preserves the existing report's replay handling.

Exclusions can bias a comparison when the retained matched PRs differ in
difficulty or finding mix from the excluded PRs. The reason buckets make the
amount and kind of omitted evidence visible; they do not estimate performance
on excluded PRs or correct that selection bias. This report does not alter
matching, choose a winner, or add a gate.
