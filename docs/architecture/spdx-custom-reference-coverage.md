# SPDX custom LicenseRef coverage companion

`evaluateSpdxCustomReferenceCoverage` is an offline companion to
[`normalizeLicenseObservations`](license-expression-normalization.md) for explicit
local SPDX `LicenseRef-...` observations, which the ordinary license expression
grammar excludes. It leaves the existing SPDX expression parser and policy mappings
unchanged.

For each caller-decoded observation (`name`, `version`, `documentId`, `reference`),
the companion resolves only exact case-sensitive `LicenseRef-[A-Za-z0-9.-]+`
references against independently supplied extracted licensing information records
keyed by exact `(documentId, licenseId)` using length-prefixed keys to prevent
delimiter collisions and isolate identical IDs across separate documents.

Statuses are strictly coverage metadata:

- `declared`: one distinct record identity matches `(documentId, licenseId)`
  (exact duplicate records count toward `matchedRecordCount` while keeping
  `distinctRecordCount` at 1).
- `missing_declaration`: no record matches when `inventoryComplete` is `true`.
- `incomplete_inventory`: no record matches when `inventoryComplete` is `false`.
- `conflicting_records`: two or more non-identical records (differing in
  `extractedTextDigest` or optional `name`) match `(documentId, licenseId)`,
  reported even when `inventoryComplete` is `false`.
- `unresolved_external_document`: `DocumentRef-[A-Za-z0-9.-]+:LicenseRef-[A-Za-z0-9.-]+`
  references whose external document scope is outside local resolution.
- `unsupported_syntax`: any other syntax, including ordinary SPDX identifiers,
  compound expressions, lowercase prefixes, empty suffixes, or operators.

Repeated observations are preserved in order with per-`(name, version, documentId,
reference)` `occurrenceCount`, `repeated`, and `summary.repeatedObservationCount`.

Input does not accept raw license text (only an opaque caller-supplied
`extractedTextDigest` and optional `name`). The companion never interprets license
text, never infers approval or compliance, and never echoes digests or text on
reference entries.

Deterministic limits bound inputs to 2,000 observations, 10,000 extracted records,
1,024 UTF-16 units per `name`/`version`/`documentId`, 256 per `reference`/`licenseId`,
128 per `extractedTextDigest`, 256 per optional record `name` and provenance string,
and 1,000,000 total characters across observations and records. Array lengths must be
nonnegative safe integers with own properties; provenance, observation, and record
fields are snapshotted once before validation.

Provenance is copied separately from reference rows. Only caller-asserted `executed`
maps to `static_tool`; `caller_claimed` and `model_inferred` map to `model_inferred`.
`static_tool` is the ceiling, not verification of execution. No I/O, network lookup,
tool execution, sandbox run, or manifest/policy change is performed.
