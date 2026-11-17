# JUnit and coverage normalizers

`CTR-E08-F05-T02` (#372) adds two pure normalizers to `@ctr/evidence`, next to the
SARIF normalizer. Both take the report bytes, trusted tool provenance (the same
`TrustedToolProvenance` SARIF uses) and the pull request's changed lines, and return
frozen records with `source: 'test'` and `evidenceLevel: 'test_reproduced'`, the
level the core source-to-level table assigns to test evidence. Normalization does
not prove a tool ran; the caller attests execution. Neither normalizer is wired
into the evidence store or a runtime yet.

## Changed lines

Callers pass `ChangedFile[]`: repository-relative head paths with inclusive line
ranges of added or modified lines. Paths must already be clean (no leading `/`,
`./`, `..`, empty segments, backslashes, colons or control characters), paths are
unique, ranges are positive and ordered, and the total is at most 200,000 lines
across at most 5,000 files. Violations raise `invalid_changed_lines`.

## JUnit XML

`normalizeJunit(bytes, provenance, changedFiles, { repositoryRoot? })` accepts a
`testsuites` or `testsuite` root, nested suites, and `testcase` elements. Status is
`error`, `failed`, `skipped` or `passed` (in that precedence). The location comes
only from the `file` attribute (inherited from the nearest suite) and `line`; it is
never inferred from `classname`. Each case gets a `change` of `changed_line`,
`changed_file`, `unchanged_file` or `unmapped`. A report without test cases is
rejected.

## Coverage

`normalizeCoverage(bytes, provenance, changedFiles, { format, repositoryRoot? })`
reads `lcov` or `cobertura-xml`; the trusted caller chooses the format, the report
never selects its parser. For every changed file it returns changed lines that are
covered, uncovered or not instrumented, as ranges, plus whether the report has a
record for the file. lcov records must open with `SF` and close with
`end_of_record`; `LF`/`LH`, when present, must agree with the `DA` lines, which
catches truncated output. Cobertura uses class `filename` and class-level `line`
records; `<sources>` paths are machine paths and are ignored.

## Paths

A trusted absolute `repositoryRoot` is stripped from absolute report paths and a
single leading `./` is accepted. Any other absolute, drive-letter or traversing path
rejects the whole report instead of being guessed at.

## Bounded XML

Both XML formats use a small parser in `src/xml.ts`: UTF-8 only, at most 8 MiB
(JUnit) or 16 MiB (coverage), bounded depth and element count, the five predefined
entities and character references only. A DOCTYPE without an internal subset is
skipped and never fetched; internal subsets, custom entities, and processing
instructions other than the XML declaration are rejected, so entity expansion and
external entity resolution cannot happen.

## Rejection reasons

All failures throw `NormalizationError` with a typed `reason`: `invalid_input`
(bad UTF-8 or malformed XML), `size_limit`, `depth_limit`, `invalid_provenance`,
`unsupported_format` (wrong root element or unknown coverage format),
`invalid_junit`, `invalid_coverage` or `invalid_changed_lines`.
