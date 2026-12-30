# Structured log schema delta

`compareStructuredLogContracts` compares two caller-normalized
`StructuredLogContract` inventories offline, alongside the existing event
validator in `structured-log-contract.ts`. Each side provides a `complete` flag
and a versioned contract listing event names and field declarations (`name`,
primitive `type` of `string`, `number` or `boolean`, `required` and `nullable`).

## Reported diagnostics

When both inventories are marked complete, the comparator reports the version pair
(`beforeVersion`, `afterVersion`), `validatorVersion`, `status: 'complete'`,
`evidenceCeiling: 'static_tool'` and deterministic diagnostics sorted by event,
field and code:

- `removed-event`: an event present in `before` is absent in `after` (no per-field
  diagnostics are emitted for the removed event).
- `removed-required-field`: a required field in `before` is absent in `after`.
- `required-became-optional`: a required field in `before` has `required: false`
  in `after`.
- `required-became-nullable`: a required, non-nullable field in `before` has
  `nullable: true` in `after`.
- `changed-field-type`: a field present in both contracts changed primitive type,
  reporting `beforeType` and `afterType`.

Multiple independent changes on the same event and field are each emitted. Field
identity is scoped to its event, so identically named fields in different events
remain independent. Additive optional fields, removed optional fields and mere
ordering changes produce no diagnostics.

If either inventory has `complete: false`, both contracts are still validated
first; on valid input the result returns `status: 'inconclusive'` with a single
`inconclusive` diagnostic while preserving `beforeVersion`, `afterVersion` and
`evidenceCeiling: 'static_tool'`.

## Bounds and validation

Inputs are validated strictly as plain objects with no mutation:

- At most 1,000 events and 10,000 total fields per contract, and at most 20,000
  diagnostics (exceeding any limit throws a generic `invalid input` error).
- Versions and identifiers are ASCII and at most 128 characters.
- Duplicate event names, duplicate field names within an event, invalid primitive
  types and non-boolean flags throw `invalid input` without echoing input values.

## Offline limits

This helper is a pure declaration comparator. It does not inspect actual log
values, run `promtool` or sandboxed tools, fetch schemas, send telemetry, infer an
outage or claim that tests, drills or load tests ran. The `static_tool` ceiling
is not an attestation that a tool executed. Provenance, inventory completeness and
snapshot binding remain the caller's responsibility. Integration into the
SignalWatch manifest, tool-pack runner and runtime remains open for the tool-pack
and runtime owners.
