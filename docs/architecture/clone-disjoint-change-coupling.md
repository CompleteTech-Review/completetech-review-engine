# Offline clone disjoint change coupling

`findDisjointChangeCoupling` inspects caller-normalized jscpd clone pairs together
with the changed-line index from `indexChangedLines`. For each canonical,
deduplicated pair with equal-length inclusive line spans, it intersects each block
separately with the changed-line ranges for its path, translates those
intersections to zero-based relative offsets (`line - block.start`), and performs a
two-pointer overlap check without expanding ranges into individual line numbers.

A pair is reported under `cues` only when both blocks intersect at least one
changed line and no relative offsets coincide. Adjacent relative offsets (for
example `2..3` and `4..5`) are treated as disjoint; any shared offset suppresses
the cue. Both source ranges (`changedRanges`) and relative offset ranges
(`changedOffsets`) are returned in deterministic canonical order. Pairs whose two
blocks have different line lengths are not aligned by offset and are listed under
`unassessed` with reason `unequal_span_length`.

Inputs are validated against the same repository-relative path, provenance, origin,
sparse-array, and `CLONE_BLOCK_MAX_PAIRS` bounds as neighboring clone evidence
helpers. Provenance must identify `jscpd` at tier `0`; `executed` origin carries
`evidenceLevel: 'static_tool'`, while non-executed origins are downgraded to
`evidenceLevel: 'model_inferred'`.

## Evidence limits

This helper emits a static review cue only. It does not prove semantic divergence,
intended duplication, or bug risk, and it does not modify clone scoring, package
exports, tool execution, or blocking policy. Disjoint line offsets can still reflect
coordinated or harmless edits (such as formatting, comments, or shifted imports),
and overlapping offsets do not guarantee equivalent edits. Equal-length spans are
required because differing lengths cannot be aligned reliably from line numbers
alone. The caller must bind the clone pairs, changed lines, provenance, and origin
to the same reviewed head revision. Use synthetic inputs in tests; no scanner
invocation is performed.
