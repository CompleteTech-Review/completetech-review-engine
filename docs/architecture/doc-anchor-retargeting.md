# Offline documentation anchor retargeting

`detectDocAnchorRetargeting` finds retained internal documentation links whose
destination is unchanged between two caller-supplied revisions and still
resolves, yet lands on a different heading. This catches silent misdirection
such as duplicate heading suffix shifts where a new heading takes an existing
rendered anchor ID and shifts the previous heading to a new suffix.

## Input model

Each snapshot provides:

- `files`: canonical, case-sensitive, repository-relative paths with optional
  `anchors` arrays. An omitted `anchors` inventory means renderer data is
  unavailable; an empty array means known empty.
- `anchors`: caller-assigned stable `headingId`, exact renderer-generated
  `anchorId` (including any duplicate-heading suffix), and one-based `line`.
- `links`: caller-assigned stable `occurrenceId`, `sourcePath`, one-based
  `line`, and extracted `destination`.

No heading text field is accepted or emitted.

## Resolution and reporting

Path and fragment resolution reuses the conventions in `internal-doc-links`:
URI schemes and protocol-relative destinations are ignored; queries before `#`
are ignored; paths and fragments are percent-decoded once and matched
case-sensitively; empty paths target the source file; root-relative paths,
backslashes, malformed encoding, control characters, and directory or escaping
paths are skipped.

Only links retained with the same `occurrenceId`, identical `destination`, and
same resolved `targetPath` in both revisions are compared. Missing files,
missing anchors, non-fragment links, and invalid destinations are skipped so
existing link checks own them.

- When either revision omits the target file's renderer inventory (and the
  other revision does not prove the anchor missing), the diagnostic is
  `inconclusive` with reason `unknown-anchors`.
- When either revision has multiple headings sharing the exact `anchorId`, the
  diagnostic is `inconclusive` with reason `ambiguous-anchor`.
- When both revisions resolve uniquely to different `headingId` values, the
  diagnostic is `retargeted` with the head link location, `targetPath`, and
  both `previousHeading` and `currentHeading` identities and locations.
- Reordered headings or moved lines with the same `headingId` are not reported.

Diagnostics are sorted by `occurrenceId` and carry `static_tool` evidence
without destination strings, anchor IDs, or heading text.

## Limits and boundaries

Each snapshot accepts at most 1,000 files, 1,000 links, and 1,000 aggregate
heading entries. Paths are limited to 512 characters, IDs to 256 characters,
and other strings to 2,048 characters. Duplicate file paths, duplicate
`occurrenceId` values, duplicate `headingId` values, missing source files, and
malformed records throw `invalid normalized input`. The helper performs no
Markdown parsing, slug generation, filesystem access, or network requests.
