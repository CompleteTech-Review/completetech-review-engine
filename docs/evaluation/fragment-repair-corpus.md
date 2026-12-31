# Documentation fragment repair corpus

`fragment-repair-corpus-v1` is a fictional offline paired inventory for
`suggestDocLinkFragmentRenames`. It checks moved target and source files,
same-file fragment changes, query preservation, escaped anchors, and two repeated
links with distinct occurrence IDs. Ambiguous former anchors and a head link
pointing to another target must remain unresolved. Unavailable base heading
metadata is also labeled unresolved and counted separately as incomplete.

The Vitest replay matches the expected destination or unresolved reason for each
occurrence. It independently passes every suggested destination through
`validateInternalDocLinks` using the head inventory. The six complete expected
suggestions produce 6 true positives, 0 false positives, and 0 false negatives:
local precision 1.00 and recall 1.00. The one unavailable-heading occurrence is
excluded from these scores and reported separately. Replacing one expected label
with `other.md#elsewhere`, a different destination that independently validates,
produces 5 true positives, 1 false positive, and 1 false negative (precision and
recall 5/6).

This is a small synthetic replay. It does not establish inventory completeness,
renderer behavior, extraction provenance, production quality, or a quality floor.
It does not edit Markdown or run external evaluations.
