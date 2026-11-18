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
identity and tier inside report bytes cannot grant authority. The origin is a
trusted caller attestation, not a cryptographic proof or an upload parameter.
A runtime must never set `executed` merely because parsing succeeded or an
uploader/model claimed execution. The exact same bytes remain advisory when
supplied with either unverified origin. No finding or blocking decision is made.

Like existing normalizers, output is an immutable normalized payload suitable
for a future EvidenceArtifact ingestion path, not an EvidenceArtifact receipt.
Before ingestion, a trusted execution boundary must bind the actual execution,
report bytes, changed ranges, tenant, repository and immutable head. The current
`EvidenceRuntime.ingest` accepts SARIF only; this change does not modify it, wire
JSON into the encrypted store, or prove runtime/head/tenant binding. Parent #72's
integrated store outcome remains open. A reported test location identifies the
test definition, not a failure stack frame or a demonstrated production defect.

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
  required counts must agree with messages. Nonempty `suppressedMessages` reject
  the report so suppressed diagnostics cannot become active findings.
- **Vitest JSON:** object with boolean `success`, `testResults`, all five test
  counters and all four suite counters. Test counters exactly account for the
  assertions; suite counters must sum consistently, but nested suites cannot be
  reconstructed from this flat format. Files require `name`, `message`, status
  `passed` or `failed` and `assertionResults`. Assertions require `fullName`,
  `failureMessages` and status `passed`, `failed`, `skipped`, `pending` or `todo`.
  Pending maps to skipped, never passed. Supplied assertion locations require a
  positive line. Passed retries may retain historical `failureMessages`; those
  messages are validated with the same bounds, then omitted from the active result
  message. Skipped/pending/todo assertions cannot carry failure messages. Passing
  files cannot contain failed assertions or an error message. File error messages
  are retained as separate error results, including collection errors with no
  assertions. A failed file without a failed assertion also produces a file-level
  error; its message is null when the flat report omits the nested-suite error.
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
commas and colons), 2,000 files and 2,000 results across the report, 100 failure messages
per assertion, 2,000 characters per diagnostic, 1,024 per test name, and 4,096
per path. Joined failure messages retain at most 2,000 characters. Bounds apply
to ignored metadata too. Before allocating the JSON graph a string-aware scan
checks depth, structural count and duplicate decoded object keys. JSON.parse
then validates grammar. No tool, external schema, filesystem or network is used.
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
Focused regression fixtures are synthetic and tests are offline. Local producer
probes with Vitest 5.1.0 reproduced a nested `afterAll` hook failure omitted from
the flat assertions and a passed retry retaining a historical error. A local
ESLint 10.15.0 rule probe confirmed a later-line exclusive column-1 endpoint.
These probes establish these producer shapes on synthetic input only; they do
not prove execution of caller-supplied reports or runtime ingestion.

Lighthouse and Playwright traces are explicitly later formats in #777. Their
audit, attachment, archive and trace semantics need separate bounded schemas and
provenance/location contracts. They are unsupported here rather than guessed at.
