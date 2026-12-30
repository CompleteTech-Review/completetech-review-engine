# Offline documentation fragment rename suggestions

`suggestDocLinkFragmentRenames` is an internal offline helper in
`packages/evidence/src/doc-link-fragment-renames.ts` that joins existing
`validateInternalDocLinks` diagnostics from the `head` revision to
caller-supplied `base` and `head` file and heading correspondence.

## Supported input subset

Each revision (`base` and `head`) supplies:

- `files`: unique normalized relative POSIX paths (no backslashes, empty, `.`,
  or `..` segments), optional unique `fileId` for matching moved files,
  optional `anchors` (exact renderer-generated anchor IDs; omitted means
  unavailable, not empty), and optional `headings` (`headingId` unique within
  the file, paired with its exact renderer-generated `anchor`).
- `links`: caller-extracted internal link occurrences with unique
  `occurrenceId`, `sourcePath` present in that revision's `files`, positive safe
  integer `line`, and `destination`.

All lists are bounded to 1000 entries per snapshot, identifiers to 256
characters, paths to 512 characters, and text values to 2048 characters without
ASCII control characters. Malformed or oversized inputs fail with the generic
error `invalid normalized input` without echoing untrusted values.

## Suggestion rules

Both snapshots are validated through `validateInternalDocLinks`. Diagnostics
are reported from `head` only, sorted deterministically by `occurrenceId`.

For a `head` diagnostic with code `missing-anchor` or `missing-file`, a
`suggestedDestination` is emitted only when all of the following hold:

1. The same `occurrenceId` exists in `base` and parses as an internal link
   with a non-empty fragment (percent-encoded fragments are decoded before
   lookup).
2. The `base` target file exists, has available `anchors` containing that
   decoded fragment, and has `headings` where that fragment maps to exactly one
   `headingId`.
3. The `base` target file maps to a `head` target file (by matching `fileId`
   when supplied, or by unchanged `path` when neither file supplies a `fileId`).
4. For `missing-anchor`, the head link resolves to that mapped file; for
   `missing-file`, its target path is absent from the head inventory. Otherwise
   the reason is `head-target-mismatch`.
5. The `head` target file has available `anchors` and `headings`, the mapped
   `headingId` is still present, and its `head` anchor exists in `head.anchors`.
6. The computed relative target from the `head` link's current `sourcePath`
   (fragment-only `#anchor` for same-file links, preserving any query string and
   percent-encoding path segments and fragment) fits within the length bound and
   passes `validateInternalDocLinks` against the `head` file inventory.

Otherwise the diagnostic is preserved as `unresolved` with a fixed reason code
and no guessed replacement.

## Evidence limits

- Evidence level is always `static_tool`.
- The helper never reads a checkout, extracts Markdown headings or links,
  infers renderer slugs, edits linked documents, or authenticates provenance.
- Callers must establish completeness and provenance of both revisions' file
  inventories, anchor lists, link extractions, and file/heading correspondence.
- The helper is intentionally internal and not re-exported from `@ctr/evidence`.
