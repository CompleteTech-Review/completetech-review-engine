# Offline Vale prose evidence projection

`projectValeProseEvidence` projects caller-normalized Vale observations for a
snapshot of reviewed prose files. It is an internal helper in `@ctr/evidence` and
is not re-exported from the package entrypoint. It runs no Vale binary, reads no
repository files, loads no style configuration, and leaves Markdown link
resolution untouched.

Execution metadata is supplied separately from observations and must specify
`tool: 'vale'`, `status: 'completed' | 'failed'`, and a pinned version matching
`major.minor[.patch]` with optional prerelease or build metadata. Absent,
empty, floating (such as `latest`), or malformed versions are rejected with a
fixed error (`invalid normalized input`) without echoing values.

Each file entry declares a canonical repository-relative POSIX path and status
(`reviewed`, `skipped`, or `failed`). Each observation retains only its `check`
identifier, `severity` (`suggestion`, `warning`, or `error`), repository `path`,
and positive integer `line`. Prose, matched text, and replacement suggestions
are omitted and never copied to the output. Lines are classified against
caller-supplied `ChangedFile` ranges via `changed-lines.ts` (`changed_line`,
`changed_file`, or `unchanged_file`). Exact duplicate `(path, line, check,
severity)` tuples are deduplicated and counted in `summary.duplicatesRemoved`,
while multiple distinct checks on the same line are preserved.

Coverage states stay distinguishable from clean coverage:

- `clean`: execution completed, at least one file was reviewed, no files were
  skipped or failed, and zero findings were accepted.
- `findings`: execution completed with complete file coverage and one or more
  accepted findings.
- `incomplete`: execution completed, but no files were reviewed or at least one
  file was `skipped` or `failed`. Top-level `evidenceLevel` is `null`; only
  `reviewed` files and their accepted findings carry `static_tool`.
- `failed`: execution failed. Top-level `evidenceLevel` is `null`, every file
  has `evidenceLevel: null`, `findings` is empty, and any raw observations are
  counted in `summary.discardedObservations`.

Inputs are bounded to 1,000 files, 2,000 observations, 512-character paths, and
128-character check identifiers and version strings. Sparse arrays, duplicate
file paths, observations targeting unknown or non-`reviewed` files, invalid
paths, and malformed line coordinates are rejected.

## Offline limits

This helper does not establish execution provenance, verify that Vale actually
ran in a Tier 0 sandbox, pin or fetch a Vale binary, parse Vale JSON output,
configure Vale styles, or modify the DocSmith manifest or UI. Integration
owners must supply authenticated execution metadata, complete prose file
inventories bound to the same reviewed head snapshot, and tool-pack sandbox
execution.
