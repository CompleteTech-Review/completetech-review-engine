# Offline Markdown footnote body retarget detection

`compareMarkdownFootnoteBodyRetargets` compares caller-extracted local footnote
uses and definitions across base and head snapshots to catch a retained use that
still resolves after an edit but now points to a different logical definition.

Each use carries a caller-resolved `occurrenceId` and is matched strictly by
`(documentPath, occurrenceId)`. Each definition carries a caller-provided stable
`definitionId`, separate from label spelling, line number and definition body
text. Both snapshots are validated through `resolveMarkdownReferences`, so label
matching stays exact and document-scoped with no extra case folding or trimming.

A `retained-reference-retargeted` diagnostic is emitted only when a retained use
resolves uniquely in both snapshots and the resolved `definitionId` changes. Two
labels swapping definitions produce diagnostics for both uses, while consistently
renumbered labels, moved definitions and body-only edits with the same
`definitionId` produce none. Removed uses, new uses, missing definitions,
ambiguous duplicate definitions and incomplete inventories do not produce
retarget diagnostics. Diagnostics contain `code`, `occurrenceId`, `documentPath`
and the base/head use and definition line numbers, sorted deterministically by
document path, head line and occurrence ID. Labels, definition IDs and document
prose are never emitted.

## Input bounds

- At most 1,000 uses and 1,000 definitions per snapshot.
- `occurrenceId` and `definitionId`: non-empty strings up to 256 characters with
  no ASCII control characters (0–31 or 127).
- `(documentPath, occurrenceId)` must be unique within each snapshot.
- `documentPath` (up to 512 characters, no backslashes, no empty, `.` or `..`
  segments), `label` (non-empty, up to 2,048 characters, no control characters),
  positive safe-integer `line` numbers and boolean `complete` follow
  `resolveMarkdownReferences`.

## Evidence limitations

This internal `@ctr/evidence` helper does not parse Markdown, render output or
fetch external links. The caller must establish document identity, honest
completeness, renderer-specific label normalization, stable `occurrenceId`
mapping and stable logical `definitionId` assignment. Its `static_tool` evidence
level covers only the offline structural comparison of caller-supplied inputs.
