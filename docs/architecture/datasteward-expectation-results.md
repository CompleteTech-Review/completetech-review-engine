# DataSteward Great Expectations results

`adaptGreatExpectationsResults` is a private offline adapter for sanitized,
already trusted Great Expectations validation outcomes. It accepts a reviewed
scope, a finding, trusted expectation bindings, and one validation run. The run
must match the reviewed installation, repository, and head SHA, and must be
marked executed before the adapter calls `assessDataStewardCi`.

Promotion requires a complete run and an actual failed result whose suite name,
suite revision, expectation type, column, and dataset reference match a trusted
binding for the finding. Reported finding IDs from Great Expectations are not
part of the result format and cannot establish identity. Repeated expectation
types on different columns remain distinct. Passed results and validation
exceptions do not count as failed expectations. An incomplete suite cannot
promote a finding.

The adapter accepts only bounded string metadata (at most 16 keys, 64 characters
per key, and 256 characters per value) and bounded scalar summary fields. Strict
schemas reject raw rows, payloads, and unknown fields with generic errors that do
not echo rejected values. It does not connect to datasets, query a store,
authenticate uploads, or publish results. Live ingestion, credentials, public
exports, and publication remain unchanged; engine owners still need to provide
trusted bindings and validation-run authority before a live integration can be
claimed.
