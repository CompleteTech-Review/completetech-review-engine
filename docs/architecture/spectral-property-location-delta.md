# Offline Spectral property-location delta

`compareSpectralPropertyLocations` is an internal helper that compares two
`admitSpectralJsonObservations` snapshots (`before` and `after`) for matching
trusted Spectral tool versions and ruleset revisions. It distinguishes a finding
that moved with its schema property from one appearing on a different property
that happens to occupy the same line.

## Matching model

Diagnostics are grouped by document path, Spectral rule identifier, and typed
logical `propertyPath`. Each segment in `propertyPath` is tagged with its type
(`number` vs `string`), so numeric array indexes such as `0` never collide with
string object keys such as `"0"`. Different documents with identical rule and
property path remain separate.

Within each `(document, rule, typed propertyPath)` group, multiplicities are
compared before using ranges for attribution:

1. Exact `(range, severity)` pairs match as `unchanged`.
2. Remaining exact `range` pairs match as `severity_changed`.
3. Remaining exact `severity` pairs match as `moved`.
4. Remaining unpaired entries on both sides match as
   `moved_and_severity_changed` in sorted range order.
5. Excess `after` entries are emitted as `added`.
6. Excess `before` entries are emitted as `removed`.

Both `before` and `after` entries retain their one-based range, severity, and
changed-line attribution (`changed_line`, `changed_file`, `unchanged_file`, or
`unmapped`). Findings are emitted in deterministic sorted order with
`evidenceLevel: 'static_tool'` and `evidence: { source: 'static_tool', tier: 0 }`.
Messages, examples, source excerpts, and arbitrary payload fields are never
copied into the output.

## Incomplete coverage and validation

Both snapshots are validated before checking coverage, so malformed reports,
unsupported admission validator versions, mismatched `toolVersion` values
(between snapshots or between a snapshot and its diagnostics), mismatched
`rulesetRevision` values, invalid paths, invalid ranges, and oversized arrays
always fail with the fixed error `invalid normalized input`.

When either snapshot sets `complete: false`, the helper returns
`status: 'incomplete'`, lists the incomplete side(s) in `incompleteSides`, and
returns an empty `findings` array. It never infers a fix from missing
coverage.

## Input assumptions and limits

- Each snapshot accepts at most 1,000 diagnostics in a dense array, paths up to
  512 characters, rule identifiers up to 256 characters, tool versions and
  ruleset revisions up to 128 characters, and logical property paths with up to
  64 segments of up to 256 characters (strings without control characters or
  non-negative safe integers).
- The admission output must use `SPECTRAL_JSON_ADMISSION_VERSION` (`1.0.0`) and
  one-based inclusive line and column coordinates.
- This internal helper does not run Spectral, parse raw tool output, execute
  OpenAPI diff, verify tool or ruleset provenance, establish report completeness,
  or export a public package API. The caller must bind both snapshots to the
  intended repository revisions, trusted tool version, and ruleset revision, and
  must attest whether coverage is complete.
