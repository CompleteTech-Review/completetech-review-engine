# Offline clone change propagation gaps

`compareCloneChangePropagationGaps` compares caller-supplied changed head lines
across equal-length, non-overlapping clone block pairs produced from the
existing jscpd pair conventions. Pairs are canonicalized in sorted block order
and deduplicated so reversed duplicate inputs yield the same result.

For each eligible pair, changed ranges intersecting each block are mapped to
0-based inclusive relative offsets using binary search and interval arithmetic,
without expanding ranges into individual lines. When both copies have edits, the
symmetric difference of their relative offset intervals is reported as
coalesced contiguous review candidates (`clone-change-propagation-gap-candidate`)
that include both corresponding source locations. Pairs with zero edits, edits
on only one copy, or identical relative edit offsets produce no candidates.

## Limitations

- Unequal-length pairs are reported as `inconclusive` with reason
  `unequal_length`; identical or overlapping same-file pairs are reported as
  `inconclusive` with reason `ambiguous_mapping`.
- A reported gap is a review candidate based purely on line-offset overlap. It
  does not claim that the two copies should be edited identically, that a bug
  exists, or that a fix is missing.
- Input bounds follow adjacent internal evidence helpers:
  `CLONE_BLOCK_MAX_PAIRS` (2,000), `indexChangedLines` file and line caps, and
  `CLONE_CHANGE_PROPAGATION_MAX_GAPS` (10,000) on emitted gaps.
- Source attribution and evidence level follow `correlateCloneBlocks`:
  `executed` maps to `static_tool`/`static_tool`, while `caller_claimed` and
  `model_inferred` map to `model`/`model_inferred`. The helper does not execute
  jscpd, establish scan completeness, register tools, or change public package
  exports.

## Rollback

Remove `packages/evidence/src/clone-change-propagation-gaps.ts`,
`packages/evidence/test/clone-change-propagation-gaps.test.ts`, this note, and
`.changeset/clone-change-propagation-gaps.md`. Because the module is internal
and unregistered, no runtime wiring or public API rollback is required.
