# Offline Spectral severity transitions

`findSpectralSeverityTransitions` is an internal `@ctr/evidence` helper that
admits decoded Spectral JSON observations for both `base` and `head` revisions
through `admitSpectralJsonObservations` and identifies retained diagnostics
whose severity increased while their logical property stayed the same.

## Severity ordering

Spectral numeric severities follow the repository convention in
`packages/evidence/src/spectral-change-evidence.ts`, where lower numbers mean
higher severity:

- `0` — error (highest)
- `1` — warning
- `2` — information
- `3` — hint (lowest)

A transition is classified as `increased` when `head.severity < base.severity`
and `decreased` when `head.severity > base.severity`.

## Matching and classification

Both sides are admitted through `admitSpectralJsonObservations` using their own
optional caller-trusted `repositoryRoot`, so relocated checkouts normalize to
the same repository-relative source file path. Diagnostics are grouped by
`(normalized source file, rule, typed propertyPath)`. Property path segments
retain their type (`number` versus `string`), so numeric array indexes such as
`0` never collide with string object keys such as `"0"`.

Within each logical property group:

1. Exact `(range, severity)` pairs are recorded under `unchangedOrMoved` with
   `status: 'unchanged'`.
2. Unambiguous exact `range` pairs with different severities are recorded under
   `increased` or `decreased` with `moved: false`.
3. Remaining exact `severity` pairs are recorded under `unchangedOrMoved` with
   `status: 'moved'`, separating line movements from severity changes.
4. When exactly one entry remains on each side, it is paired as `increased` or
   `decreased` with `moved` indicating whether the range changed.
5. When multiple remaining entries exist on both sides and cannot be
   unambiguously paired (including duplicate exact-range occurrences with
   distinct severities), the helper records them under `ambiguous` with all
   candidate `base` and `head` occurrences rather than fabricating a pairing.
6. Unpaired entries remaining on only one side are recorded under `added`
   (newly introduced diagnostics) or `removed`.

All output lists are deterministically sorted regardless of input report order.
Base and head occurrences preserve one-based inclusive locations and
changed-line attribution (`changed_line`, `changed_file`, `unchanged_file`, or
`unmapped`). Messages, examples, and arbitrary payload fields are never copied
into the output.

## Validation, incomplete input, and input bounds

Both snapshots are validated and admitted before checking coverage. Mismatched
`toolVersion` values, mismatched `rulesetRevision` values, malformed paths or
ranges, invalid severities, and malformed inputs fail with the fixed error
`invalid normalized input`, even when `complete` is `false`.

When either snapshot sets `complete: false`, the helper returns
`status: 'incomplete'`, lists the incomplete side(s) in `incompleteSides`, and
returns empty arrays for all result buckets.

Input bounds inherit from `spectral-json-admission` and
`spectral-change-evidence`:

- Up to 1,000 observations and 1,000 changed-file entries per snapshot in dense
  arrays.
- Up to 64 logical property path segments per observation, each string up to
  256 characters (no control characters) or a non-negative safe integer.
- Ruleset revisions and tool versions up to 128 characters.
- Source paths up to 4,096 characters on input and normalized repository paths
  up to 512 characters.
- Reviewed document inventories and changed-line ranges follow the shared
  `changed-lines` and `spectral-change-evidence` limits.

## Evidence limitations

- This helper is internal to `@ctr/evidence` and is not exported from the
  package entry point.
- It does not invoke Spectral or OpenAPI diff, parse raw tool output, fetch
  external references, or verify tool/ruleset provenance or report completeness.
- Output evidence stays capped at `evidenceLevel: 'static_tool'` and
  `evidence: { source: 'static_tool', tier: 0 }`. It never implies that
  runtime tests, drills, or load tests ran.
- The caller is responsible for pinning and attesting `toolVersion`,
  `rulesetRevision`, `repositoryRoot`, `reviewedDocuments`, and `complete` for
  each revision.
