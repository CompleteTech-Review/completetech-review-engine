# Log array element contracts

`compareLogArrayElementContracts` extends offline structured log declaration
comparison to retained arrays of objects. Each event declares fields that may be
primitives (`string`, `number` or `boolean`), `object` nodes with explicit
`properties`, or `array` nodes with an explicit decoded `items` schema.

When both inventories are complete, the comparator walks matching event
identities and emits deterministic `static_tool` diagnostics using segment
paths. Array boundaries are represented explicitly by the `[]` segment, keeping
identical field names inside and outside an array (and literal dotted keys such
as `a.b`) unambiguous. Reordered declarations and added optional fields produce
no diagnostics.

## Supported checks

- Removal of a required field or element field (`removed-required-field`)
- Weakening of a required field or element field to optional
  (`required-became-optional`)
- Primitive-to-primitive type changes (`changed-field-type`)
- Nested objects and nested arrays of objects within the depth bound

A removed required container (object or array) is reported once at its own path;
its descendants are not traversed. Optional object and array containers still
have their declared child requirements compared.

## Inconclusive cases and bounds

If either inventory is incomplete (`complete: false`), the result is
`status: 'inconclusive'` with a single `incomplete-snapshot` diagnostic.
Retained array elements declared as `union`, `tuple` (heterogeneous tuples) or
`unavailable` are marked `inconclusive` with their event, array-boundary path
and reason; other comparable fields in the same run continue to be reported.
Changes between primitive and container kinds, between object and array fields,
or between object and array element schemas are also inconclusive, with reason
`kind-change` at the affected field or element path. Primitive-to-primitive
changes continue to use `changed-field-type`.

The validator accepts only plain objects, unique event names, unique sibling
field names, ASCII identifiers and versions up to 128 characters, and explicit
boolean `required` flags. It bounds inputs to at most 1,000 events, 10,000
fields across all nesting levels, eight schema levels (counting both objects
and array boundaries) and 20,000 diagnostics. Invalid or oversized inputs throw
`invalid input`.

## Limits

This module stays internal to `@ctr/evidence` and operates solely on
caller-normalized schema metadata. It never reads or prints log payloads, runs
external tools or changes package exports, policy or live execution.
`static_tool` is an evidence ceiling, not a claim that a live check ran.
Sandbox integration, normalizer wiring and any model-only or Tier 0 baseline
decision remain open with their owners.
