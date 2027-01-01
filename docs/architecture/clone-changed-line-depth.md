# Offline clone changed-line depth

`measureCloneChangedLineDepth` counts how many distinct peer blocks each changed
line participates with in a caller-normalized jscpd snapshot. Unlike a union of
covered lines (`summarizeCloneChangedLineCoverage`), depth reveals when an
additional duplicate copy appears on lines that were already covered by another
clone pair.

## Normalization and interval operations

- Reuses `ClonePair`, `CloneBlock`, `ChangedFile`, `LineRange`, and
  `CloneBlockGrowthSettings`.
- Canonicalizes mirrored pairs `(A, B)` and `(B, A)` so each unordered pair is
  counted once per side. Degenerate self-pairs are ignored.
- Merges overlapping or adjacent subject intervals referencing the same peer
  block so repeated observations for the same peer do not inflate depth.
- Uses a sweep-line algorithm over merged interval boundaries rather than
  expanding ranges into individual line numbers, keeping large spans bounded.
- Emits compact, sorted, non-overlapping ranges of equal depth with sorted peer
  locations capped at `maxPeersPerRange` (default `16`), reporting any remainder
  in `omittedPeerCount`.

## Comparison semantics

`compareCloneChangedLineDepth` compares base and head depth exclusively across
explicitly supplied 1:1 `correspondences` (`basePath`, `baseStart`, `headPath`,
`headStart`, `lineCount`) intersected with `changedFiles` on the head side. It
returns `incomparable` when either snapshot or the changed-file list is missing,
when either scan has `coverage: 'unavailable'`, or when pinned detector settings
(`toolName`, `toolVersion`, `settingsFingerprint`) differ.

## Evidence limits

- This helper is purely static (`evidenceCeiling: 'static_tool'`) and defines no
  policy thresholds, pass/fail gates, or severity classifications.
- Peer deduplication merges both overlapping subject intervals referencing the
  same peer block and overlapping peer intervals in the same file active on the
  same subject lines. Adjacent, non-overlapping peer intervals remain distinct.
- Line correspondence must be supplied explicitly by the caller. Unmapped lines
  are excluded from comparisons rather than guessed.
- Report completeness, identical detector configuration, and provenance binding
  are attested by the caller.
- This module remains internal to `@ctr/evidence` and does not alter package
  exports, sandbox execution, or publication.
