# Radon changed-scope attribution

`attributeRadonChangedScopes` is an internal `@ctr/evidence` helper that resolves
which measured Radon function or method owns each changed line range when Radon
reports nested scopes. It reuses `projectRadonComplexity` to validate and preserve
the caller's complexity measurements, threshold violations, and parsing errors,
and reuses `indexChangedLines` to normalize head-side changed line ranges.

## Ownership model

For every measured file, observations are sorted canonically by
`(line, column, endLine, endColumn, name, complexity)` and assigned a deterministic
`scopeId`. Changed line ranges are partitioned into elementary segments at
observation start and end boundaries so ownership is resolved per segment rather
than by iterating over every line number.

Strict containment uses line spans: scope `A` strictly contains scope `B` when
`A.line <= B.line`, `B.endLine <= A.endLine`, and at least one endpoint is strict.

- **Direct ownership (`directChangedRanges`)**: a segment has exactly one minimal
  (innermost) covering scope.
- **Descendant-only changes (`descendantChangedRanges`)**: enclosing ancestor
  scopes receive the segment as a descendant change rather than a direct edit, so a
  parent above threshold can be distinguished from a directly edited function.
- **Ambiguous ownership (`ambiguousChangedRanges`, `ambiguousRanges`)**: two or more
  minimal covering scopes cannot be ordered by line span. Same-span overlap is
  recorded as `same_line_span`; partially overlapping spans are recorded as
  `crossing_spans`. Candidate scope IDs and names are preserved explicitly.
- **Unattributed changed lines (`unattributedChangedRanges`)**: changed lines in a
  measured file that fall outside every reported Radon scope.
- **Unrelated or untouched files**: changed lines in files outside `reviewedFiles`
  do not affect measured files, and scopes in files absent from `changedFiles` are
  marked `unchanged_file`.

Original complexity measurements, `static_tool` provenance, `measuredFiles`,
`parsingErrors`, and threshold violations are preserved in deterministic sorted
order under input reordering.

## Input bounds

Input validation is delegated to `projectRadonComplexity` and `indexChangedLines`:

- `radonVersion`: pinned `MAJOR.MINOR.PATCH` (optional `.postN`), at most 128 chars.
- `threshold`: safe integer in `[0, 1_000_000]`.
- `reviewedFiles`: 1 to 5,000 unique repository-relative paths, with exactly one
  `measured` or `parsing_error` report per reviewed file.
- `observations`: up to 100,000 total observations across all measured reports,
  with valid coordinates and safe integer complexity in `[0, 1_000_000]`.
- `changedFiles`: up to 5,000 files and 200,000 total changed lines.

## Evidence limitations

- This helper is offline and internal to `@ctr/evidence`; it does not parse source,
  execute Radon, authenticate version claims, or verify report completeness.
- Changed-line inputs carry line numbers without column ranges, so multiple scopes
  sharing the same line span cannot be disambiguated and remain explicit as
  `same_line_span` ambiguity.
- No baseline Radon report is accepted, so `baselineStatus` is always
  `'unavailable'` and `complexityDeltaKnown` is always `false`; this module never
  claims that measured complexity increased.
- Parsing error files are returned separately in `parsingErrors` and are not
  attributed as clean or unchanged.
