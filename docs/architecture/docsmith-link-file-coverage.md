# DocSmith link and Markdown file coverage

`composeDocSmithLinkFileCoverage` is an internal offline helper in
`@ctr/evidence` (not re-exported from the package entry point) that joins
[DocSmith's Markdown file baseline](docsmith-file-baseline.md) with
[offline internal documentation link validation](internal-doc-links.md) over one
caller-admitted changed Markdown inventory and revision.

## Contract

- The caller supplies a single `revision` alongside matching `revision` fields
  on `linkExtraction` and `targetInventory`. Revisions must be non-empty,
  trimmed, control-character-free strings up to 128 characters. Any mismatch is
  rejected with a generic error (`invalid DocSmith link file coverage input`)
  without echoing input values.
- `baseline` is composed via `composeDocSmithFileBaseline`. Each file row keeps
  independent per-file statuses for `markdownlint`, `vale`, and
  `linkExtraction` (`reviewed`, `skipped`, `failed`, or `unavailable`), plus a
  per-file `linkCheck` status and `linkDiagnosticCount`.
- When extraction completes and both the changed inventory and full
  `targetInventory.files` (including unchanged destination files) are present,
  links are validated via `validateInternalDocLinks`.
- Every extracted link's `sourcePath` must belong to the changed Markdown
  inventory and have `linkExtraction` status `reviewed`; foreign source paths
  (including unchanged files present only in `targetInventory`) and links from
  skipped or failed files are rejected.
- Zero extracted links (`links: []`) is distinct from missing extraction output
  (`links: undefined`): an empty array on a completed run with full coverage
  and an available target inventory is `clean` (`extractedLinkCount: 0`), while
  omitted `links` is `unavailable` (`extractedLinkCount: null`,
  `evidenceLevel: null`).
- Missing anchor inventories surface as `unknown-anchors` diagnostics and increment
  `unverifiedCount`. The link check is never marked `clean` when extraction
  failed, extraction output is missing, any file was skipped or failed, the
  changed inventory is empty or unavailable, the target inventory is
  unavailable, or any target anchor cannot be verified.
- A broken or invalid link (`missing-file`, `missing-anchor`, or
  `invalid-destination`) yields `findings` independently of clean Vale or
  markdownlint results.
- Evidence is always capped at `static_tool` (or `null` when unavailable,
  incomplete, or failed). Raw destinations and untrusted extra fields are never
  copied to the result. Inputs are not mutated and outputs are frozen.

## Bounds and offline limits

- Bounds match the underlying helpers: up to 1,000 changed Markdown files,
  1,000 target inventory files, 1,000 extracted links, 1,000 aggregate anchors,
  and 128-character revision strings. Sparse arrays are rejected.
- This helper does not fetch external links, run Vale/markdownlint/link-checker
  binaries, read repository files, execute a sandbox, authenticate revisions or
  provenance, or modify the DocSmith manifest or UI. Callers remain responsible
  for authenticated revision binding, complete inventories, and tool-pack
  execution.
