# JUnit and coverage normalizers

`CTR-E08-F05-T02` (#372) adds two pure normalizers to `@ctr/evidence`, next to the
SARIF normalizer. Both take the report bytes, trusted tool provenance (the same
`TrustedToolProvenance` SARIF uses) and the pull request's changed lines, and return
frozen records with `source: 'test'` and `evidenceLevel: 'test_reproduced'`, the
level the core source-to-level table assigns to test evidence.

`EvidenceRuntime.ingest` invokes these normalizers before encryption when
`report.kind` is `junit` or `coverage`. The
[encrypted evidence operator](../operations/encrypted-evidence.md#commands-and-signed-downloads)
accepts `junit`, `lcov` and `cobertura-xml` with a separate file of changed lines.
The normalizers report specific rejection reasons. The runtime maps a
normalization failure to the generic `invalid` error.

The caller must verify the tool execution and bind the report bytes and
changed ranges to the same tenant, repository and immutable head before
ingestion or policy use. Tool names, versions, LCOV source identities and literal
file and line matches alone do not establish that provenance or head binding.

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

Cobertura accepts the bounded element hierarchy
`coverage/packages/package/classes/class/lines/line`. The root may also contain
`sources/source`, a class may contain `methods/method/lines/line`, and any line
may contain `conditions/condition`. Each container (`packages`, `sources`,
`classes`, `methods`, `lines`, `conditions`) occurs at most once per parent.
Containers may be empty or absent, but the report must contain at least one
class with a valid `filename`. Other elements, misplaced known elements,
non-whitespace text outside `source`, and nested markup in `source` or
`condition` raise `invalid_coverage`. This validates the entire bounded tree,
including subtrees whose values are ignored; an extension cannot hide an
uncovered line.

Class `filename` and class-level line records supply coverage evidence.
`<sources>` text is an inert machine path and never resolves a filename. Every
line, including a method line, must have a valid positive `number` and canonical
nonnegative `hits`. Method line numbers must also exist in their containing
class's line records. Method hits may differ from class hits and are deliberately
ignored, so duplicate method data cannot add coverage. Branch attributes,
condition attributes and method aggregate attributes are ignored; this normalizer
only establishes class-level line coverage.

Optional root `lines-valid` and `lines-covered` must be canonical nonnegative
decimal integers (zero or at most 15 digits without leading zeros). Each must
exactly match the accepted evidence for the entire report, independently of the
other attribute's presence and of the caller's changed-line selection. For each
scope, `valid` counts distinct canonical `(filename, line number)` pairs and
`covered` counts those with any positive class-level hit. Repeated records and
overlapping classes or packages are merged within that scope, never counted
again; files without lines add zero to both counters. A producer that sums
class totals despite overlapping source lines must adapt its aggregates to this
contract before normalization. The normalizer rejects that ambiguous aggregate
convention rather than silently choosing a different denominator.

Optional `line-rate` on every class, package and the root is checked against
that scope's distinct line pairs. A rate is `0` or `1`, optionally followed by
one to 15 decimal places (only zeros after `1`); exponents, leading zeros,
whitespace and other forms are unsupported. A value of zero or one is an exact
assertion, and an empty scope must use zero. Interior rates may differ from the
exact covered/valid ratio by **less than one unit of the last supplied decimal
place**, accommodating rounding and truncation without floating-point comparison
error. For example, two of three lines permits `0.6666`, `0.6667` or `0.67`;
one of two rejects `0.4`, `0.6`, `0` and `1`. Producers that round a nonzero or
non-full ratio all the way to an endpoint must supply more precision. These are
explicit supported accounting and precision rules, not a promise to accept every
Cobertura producer or to validate every attribute in a Cobertura DTD. No schema
or external source is fetched during normalization.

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

Direct text retained for diagnostics is capped at 4,096 characters per element.
A separate boolean records whether **any** direct decoded text or CDATA contains
characters other than XML whitespace (space, tab, carriage return and line feed),
including content beyond that retained prefix. Cobertura's structural validation
uses this complete-text flag; diagnostic truncation never hides invalid content.
JUnit outcome status continues to come from outcome elements, not diagnostic text.

Limits are 8 MiB for JUnit and 16 MiB for coverage, with additional bounds on
depth and element count.

## Rejection reasons

All failures throw `NormalizationError` with a typed `reason`: `invalid_input`
(bad UTF-8 or malformed XML), `size_limit`, `depth_limit`, `invalid_provenance`,
`unsupported_format` (wrong root element or unknown coverage format),
`invalid_junit`, `invalid_coverage` or `invalid_changed_lines`.

## Tier 1 integration boundary

For #898, main already has the JUnit, LCOV, Cobertura and Vitest JSON
normalizers and the engine ingestion path above. The offline runtime tests cover
Tier 1 JUnit and LCOV reports, including a failed test and an uncovered changed
line, and reject malformed reports before metadata reservation, key generation
or object access. This demonstrates normalization before this engine's encrypted
object storage, not normalization before a companion Action upload. The caller
supplies the tier and is responsible for verifying execution and authorization.

The customer-CI runner and its data-declared adapter registry are a separate
prerequisite (#609); this repository's pure parsers do not run customer tools.
Build and type-check execution adapters and their result contracts are not present.
The companion Action upload integration is separate work; its supported runner,
identity, immutable-head binding and failure behavior still need end-to-end
verification. The original §6A table remains unavailable, so the owner must recover
or identify the authoritative tool list before complete coverage can be assessed.
