# Tool JSON normalization

`CTR-E08-F05-T03` (#777) adds `normalizeToolJson` to `@ctr/evidence`, beside
SARIF, JUnit and coverage. ESLint and Vitest are current repository tools; their
JSON reports provide useful diagnostics and test evidence without inventing a
generic, tool-independent result format. The function consumes bytes, separate
`TrustedToolProvenance`, `ChangedFile[]` and required `ToolJsonOptions`.
The trusted caller selects `eslint-json` or `vitest-json`; report fields never
select the adapter. Tool names must be exactly `eslint` or `vitest`, respectively.
The version comes from the caller because neither format identifies its version.

This is an explicitly identified component interpretation under the
[replacement contract](../spec/replacement-contract-v1.md), derived from #777's
schema-validation criterion, CTR-REQ-025 and CTR-REQ-049. The unavailable original
Spec v1.2 sections 6A and 30.2 have not been recovered or verified.
No ADR is needed: these pure adapters add no vendor or execution authority.

## Authority and persistence

The caller must explicitly supply `origin`. `caller_claimed` and `model_inferred`
both produce `source: model`, `evidenceLevel: model_inferred`. Only `executed`
produces the existing source-to-level assignments: ESLint `static_tool` /
`static_tool`, Vitest `test` / `test_reproduced`. Origin, source, level, tool
identity and tier inside report bytes cannot grant authority. A trusted caller
sets the origin. Never let an untrusted uploader choose `executed` or infer
execution from successful parsing. The same bytes remain advisory with either
unverified origin. Normalization makes no finding or blocking decision.

`normalizeToolJson` returns an immutable payload. To store a report through
`EvidenceRuntime.ingest`, supply `binding`, `expiresAt`, `provenance` and
`report`. Set `report.kind` to `tool-json` and include the bytes, changed files
and options for format and origin. The runtime normalizes the bytes before
encryption. The caller must authorize the tenant, review run and head in
`binding` and verify the provenance.

The
[encrypted evidence operator](../operations/encrypted-evidence.md#commands-and-signed-downloads)
reads the binding, expiry and provenance from a trusted profile. For
`eslint-json` and `vitest-json`, the operator also supplies the changed-line
file and the origin as command-line arguments.

In both paths, verify that the report and changed ranges belong to the reviewed
repository and commit. A reported test location identifies the test definition.
It does not locate a failure in production code. Live producer authorization
and deployment of the store remain open under #72.

## Supported schemas

The adapters validate the consumed schema with explicit runtime predicates,
following the SARIF adapter's dependency-free convention. They validate every
file/result, location, outcome and counter listed here. Unused extension fields
are ignored after global JSON bounds and duplicate-key validation; this is a
bounded supported subset, not validation of every upstream extension.

- **ESLint JSON:** array of unique file records, each with `filePath`, `messages`,
  `errorCount` and `warningCount`. Messages require `ruleId` (string or null),
  `message` and severity 1 (medium) or 2 (high). Optional boolean `fatal` is only
  valid at severity 2 and produces an error. Optional `fatalErrorCount` and the
  required counts must agree with active messages. Optional `suppressedMessages`
  (emitted for every `eslint-disable` of a real violation or bulk suppression)
  is a bounded array whose entries pass the same message validation, are never
  fatal and carry a nonempty `suppressions` list of `{ kind, justification }`.
  Suppressed diagnostics stay inert: they never become results, never satisfy
  the active counters and are not counted in the output.
- **Vitest JSON:** object with boolean `success`, `testResults`, all five test
  counters and all four suite counters. Test counters exactly account for the
  assertions; suite counters must sum consistently, but nested suites cannot be
  reconstructed from this flat format. Files require `name`, `message`, status
  `passed` or `failed` and `assertionResults`. Assertions require `fullName`,
  `failureMessages` and status `passed`, `failed`, `skipped`, `pending` or `todo`.
  `fullName` is a string; an empty name (Vitest's output for an unnamed test) is
  labelled `vitest test`, and long names are truncated rather than rejected.
  Pending maps to skipped, never passed. Supplied assertion locations require a
  positive line. Passed retries may retain historical `failureMessages`; those
  messages are validated with the same bounds, then omitted from the active result
  message. Empty or whitespace-only failure strings are valid producer output
  (for example, a test that throws an empty string); a failed assertion retains
  failed status and high severity with a null diagnostic when all its messages
  are blank. Skipped/pending/todo assertions cannot carry failure messages. Passing
  files cannot contain failed assertions or an error message. File error messages
  are retained as separate error results, including collection errors with no
  assertions. A failed file without a failed assertion also produces a file-level
  error; its message is null when the flat report omits the nested-suite error.
  A failed file that has a failed assertion and an empty file message emits no
  separate file-level error result; the failed assertion represents it.
  This preserves the reported failure without inventing an assertion or diagnostic.
  A claimed success contradicting failed files or suites rejects. `reportedSuccess`
  preserves the producer claim; empty reports, skipped tests and ignored
  snapshot/coverage metadata do not prove success.

Locations use positive safe integers, inclusive output spans and coherent columns.
ESLint reports exclusive end columns: when a later end line has `endColumn: 1`,
the inclusive span ends on the preceding line. Same-line point locations remain
on their reported line; absent end columns retain the reported end line. This
conversion applies only to ESLint.
Missing locations stay at file granularity. Any overlap between a span and a
changed range is `changed_line`; other matches follow the existing changed-file
semantics. Paths use the existing literal POSIX filename rules: one leading
`./` is allowed, a trusted clean absolute checkout root can be stripped, and
other absolute, traversing, drive-letter, backslash or control-character paths
reject. Paths are not URI-decoded or resolved through the filesystem. Duplicate
canonical file records reject instead of double counting evidence.

## Limits and rejection

Limits are 4 MiB of fatal UTF-8, depth 24, 100,000 structural items (containers,
commas and colons), 2,000 files and 2,000 results across the report, 2,000
suppressed messages per ESLint file, 100 failure messages per assertion and 100
suppressions per suppressed message. Text bounds count UTF-16 code units
(JavaScript string length), not bytes or code points. ESLint messages and
justifications allow 2,000, rule IDs and suppression kinds 512, and paths 4,096.
Vitest failure messages, file messages and test names allow 65,536 raw units
each (`TOOL_JSON_MAX_RAW_TEXT`), because real stack traces routinely exceed the
output bound; they are then truncated to 2,000 per message (joined failure
messages too) and 1,024 per test name, never splitting a surrogate pair. Bounds
apply to ignored metadata too.

The file and structural caps reject whole reports, with practical consequences:
ESLint lists every linted file, including clean ones, so a run over more than
2,000 files rejects with `size_limit` and callers should lint changed files or
split the run. Vitest's optional `coverageMap` is ignored but still counted
against the byte and structural caps; a coverage-enabled JSON report can easily
exceed 100,000 items, so produce the test JSON without coverage and submit
coverage separately as lcov or Cobertura through the coverage normalizer.

Before allocating the JSON graph a string-aware scan checks depth, structural
count and duplicate decoded object keys. JSON.parse then validates grammar. No tool, external schema, filesystem or network is used.
All output records and arrays are frozen; failures expose fixed
`NormalizationError` diagnostics: `invalid_input`, `size_limit`, `depth_limit`,
`invalid_json`, `invalid_provenance`, `invalid_changed_lines`, `unsupported_format`.

## Format references and deferred work

Official sources inspected for this contract:
[ESLint formatters](https://eslint.org/docs/latest/use/formatters/#json),
[ESLint result/message types](https://eslint.org/docs/latest/integrate/nodejs-api#-lintresult-type),
and [Vitest JSON reporter](https://vitest.dev/guide/reporters.html#json-reporter).
The pinned Vitest 5.1.0 installed reporter and type definitions additionally
confirm skipped/pending/todo statuses and the flat assertion representation.
Most focused regression fixtures are synthetic and tests are offline. Four
committed fixtures are real producer output with only the local checkout root
replaced by a CI-style root: a Vitest 5.1.0 `toEqual` failure whose single
failure message exceeds 2,000 units, and an ESLint 10.15.0 report with
directive-suppressed diagnostics, plus Vitest 5.1.0 reports for `throw ''` in a
failing test and in the first attempt of a subsequently passing retry. Local producer
probes with Vitest 5.1.0 reproduced a nested `afterAll` hook failure omitted from
the flat assertions and a passed retry retaining a historical error. A local
ESLint 10.15.0 rule probe confirmed a later-line exclusive column-1 endpoint.
These probes establish these producer shapes on synthetic input only; they do
not prove execution of caller-supplied reports or runtime ingestion.

Lighthouse and Playwright traces are explicitly later formats in #777. Their
audit, attachment, archive and trace semantics need separate bounded schemas and
provenance/location contracts. They are unsupported here rather than guessed at.
