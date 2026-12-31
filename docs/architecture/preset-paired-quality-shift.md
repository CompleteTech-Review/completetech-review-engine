# Paired preset precision and recall shift

`presetPairedQualityShift` compares two explicitly selected versioned groups from
`presetPrFindingRatesReport`. The selected groups must share corpus digest, agent
and agent version, preset and preset version; model pins may differ. Selection uses
each group's full corpus, agent, preset and model pins. The report is an internal
offline helper and does not change default metrics or release gates.

Pull requests match by trimmed, lowercased repository and pull request number,
using the existing normalization. A PR is eligible only when it has exactly one
run on each side and both runs map the same case IDs to the same head digests.
The paired counts are recomputed from those common cases, then precision and
recall are calculated from summed TP, FP and FN. A zero denominator remains
`null`. PRs absent on one side, with duplicate run membership, or with different
case/head coverage are listed under `excludedPullRequests` with a reason.
Unmapped completed case and finding counts are copied from each selected side to
`unmapped`, separately from paired and excluded PRs.

The caller remains responsible for trusted group selection, mapping provenance,
and tenant isolation. The report checks receipt and mapping consistency through
`presetPrFindingRatesReport`; it cannot establish authentic repository
attribution or prove provider execution. Synthetic tests cover unequal finding
counts, head changes, different PR rosters, duplicate run membership, repository
identity, input ordering, and null denominators. No production threshold,
release gate, or default metric is altered.
