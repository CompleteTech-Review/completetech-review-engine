# JUnit and coverage normalizers

`CTR-E08-F05-T02` (#372) adds two pure normalizers to `@ctr/evidence`, next to the
SARIF normalizer. Both take the report bytes, trusted tool provenance (the same
`TrustedToolProvenance` SARIF uses) and the pull request's changed lines, and return
frozen records with `source: 'test'` and `evidenceLevel: 'test_reproduced'`, the
level the core source-to-level table assigns to test evidence. Normalization does
not prove a tool ran; the caller attests execution. Neither normalizer is wired
into the evidence store or a runtime yet. The trusted caller must bind the actual
tool execution, report bytes and caller-computed changed ranges to the same tenant,
repository and immutable head before ingestion or policy use. Tool names, versions,
LCOV source identities and literal file/line matches alone do not establish that
provenance or head binding.

## Changed lines

Callers pass `ChangedFile[]`: repository-relative head paths with inclusive line
ranges of added or modified lines. Paths must already be clean (no leading `/`,
`./`, `..`, empty segments, backslashes, colons or control characters), paths are
unique, and each range has positive endpoints in ascending order. The input
allows up to 5,000 files and 200,000 ranges before merging, covering up to
200,000 distinct lines. Sparse lists and other violations raise
`invalid_changed_lines`.

## JUnit XML

`normalizeJunit(bytes, provenance, changedFiles, { repositoryRoot? })` accepts a
`testsuites` or `testsuite` root, nested suites, and `testcase` elements. Status is
`error`, `failed`, `skipped` or `passed` (in that precedence). The location comes
only from the `file` attribute (inherited from the nearest suite) and `line`; it is
never inferred from `classname`. Each case gets a `change` of `changed_line`,
`changed_file`, `unchanged_file` or `unmapped`. A report without test cases is
rejected.

The supported structure has `testsuite` children under `testsuites`, nested
`testsuite` children under a suite, and `testcase` children directly under a suite.
`error`, `failure` and `skipped` must be direct children of a test case. The only
other direct children accepted on these containers are `properties`, `system-out`
and `system-err`. These metadata/output elements and outcome bodies may contain
extension markup, but no result-bearing `testsuites`, `testsuite`, `testcase`,
`error`, `failure` or `skipped` node may appear in an unsupported position, even
inside ignored metadata. Unsupported structures raise `invalid_junit`; outcomes
are never inferred from arbitrary descendants.

The optional `tests`, `failures`, `errors` and `skipped` attributes on every suite
and on a `testsuites` root must be canonical nonnegative decimal integers (zero or
up to nine digits without leading zeros). Each supplied value must equal the
normalized counts for all test cases in that container's complete descendant-suite
subtree, counting each test case once. A parent suite includes its own cases plus
all nested suites; a `testsuites` root includes all its suites. Status counters
use the same error/failure/skipped precedence as the returned cases. Missing
counters remain supported independently, and an empty nested suite may declare
zero counters. Contradictory, malformed or direct-cases-only counters on a parent
that also contains nested cases raise `invalid_junit`. This is a bounded accounting
contract, not a claim to support every producer's aggregate convention.

The `line` attribute must be a positive, 1-based source line. The Vitest JUnit
reporter and `jest-junit` omit `file` by default. Their `addFileAttribute` options
emit the file path and leave the line unset, so these reports map at file
granularity. See the [Vitest JUnit reporter source](https://github.com/vitest-dev/vitest/blob/main/packages/vitest/src/node/reporters/junit.ts)
and [jest-junit testcase serializer](https://github.com/jest-community/jest-junit/blob/master/utils/buildJsonResults.js).

Pytest's default `xunit2` output omits both attributes. Pytest's `xunit1` and
`legacy` output includes zero-based lines. A trusted caller must convert those
lines to 1-based before normalization. See the [pytest serializer](https://github.com/pytest-dev/pytest/blob/main/src/_pytest/junitxml.py)
and [pytest's XML output examples](https://github.com/pytest-dev/pytest/blob/main/doc/en/how-to/output.rst).

## Coverage

`normalizeCoverage(bytes, provenance, changedFiles, { format, repositoryRoot? })`
reads `lcov` or `cobertura-xml`; the trusted caller chooses the format, the report
never selects its parser. For every changed file it returns changed lines that are
covered, uncovered or not instrumented, as ranges, plus whether the report has a
record for the file. A missing line record is `notInstrumented`, including when an
entire file is unreported; that classification does not prove the line is
non-executable or covered. Only an explicit positive hit count establishes covered
status within the supplied report. The supported LCOV subset accepts blank lines, `#` comment
lines, and `TN` between source sections or before the first one. An `SF` record
opens each section and preserves filename whitespace. A payload beginning with
digits followed by a comma is reserved for indexed SF syntax and raises
`invalid_coverage`. Other commas are allowed in filenames. The section allows one
nonempty `VER`, `DA` records with optional checksums, and at most one each of
`LF` and `LH`. Supplied totals must agree with the `DA` lines. Conflicting
explicit versions for the same repository file or explicit checksums for the
same source line raise `invalid_coverage` before the records can be combined.
A section ends with `end_of_record`.
Within a section, the parser skips the payloads of function records `FN`,
`FNDA`, `FNF`, `FNH`, `FNL`, and `FNA`, and branch records `BRDA`, `BRF`,
and `BRH`. Other keys, including the upstream `KF` marker, raise
`invalid_coverage`.
See the [LCOV tracefile format in geninfo(1)](https://github.com/linux-test-project/lcov/blob/master/docs/man/geninfo.rst#tracefile-format).

Cobertura uses class `filename` and class-level `line`
records; `<sources>` paths are machine paths and are ignored.

## Paths

A trusted absolute `repositoryRoot` is stripped from absolute report paths and a
single leading `./` is accepted. Any other absolute, drive-letter or traversing path
rejects the whole report instead of being guessed at.

## Bounded XML

Both XML formats use a UTF-8 subset of XML 1.0. The parser accepts an optional
XML declaration, well-formed comments, and a DOCTYPE whose name matches the root.
A DOCTYPE may carry a quoted `SYSTEM` or `PUBLIC` external identifier, which the
parser skips without loading. Internal subsets, custom entities, and other
processing instructions raise `invalid_input`. The parser expands only the five
predefined entities and bounded character references. XML names use ASCII letters
or underscores to start, with ASCII letters, digits, underscores, hyphens, dots,
and colons allowed thereafter. See the [XML 1.0 specification](https://www.w3.org/TR/xml/).

Limits are 8 MiB for JUnit and 16 MiB for coverage, with additional bounds on
depth and element count.

## Rejection reasons

All failures throw `NormalizationError` with a typed `reason`: `invalid_input`
(bad UTF-8 or malformed XML), `size_limit`, `depth_limit`, `invalid_provenance`,
`unsupported_format` (wrong root element or unknown coverage format),
`invalid_junit`, `invalid_coverage` or `invalid_changed_lines`.
