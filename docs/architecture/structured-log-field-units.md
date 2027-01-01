# Structured log field units

`compareStructuredLogFieldUnits` is an internal `@ctr/evidence` helper that
compares declared measurement units on numeric structured log fields across two
caller-normalized, versioned inventories. It detects cases where an exact
event name, field name and `number` type are preserved while the declared unit
changes (for example, `ms` to `s`).

It is not exported from `packages/evidence/src/index.ts`.

## Input contract

Each side (`before` and `after`) supplies a plain-object inventory with:

- `source`: non-empty ASCII source identifier (up to 256 characters, matching
  `/^[A-Za-z0-9_][A-Za-z0-9_./:@-]{0,255}$/`).
- `version`: non-empty ASCII version identifier (up to 128 characters, matching
  `/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/`).
- `complete`: boolean indicating whether the caller considers the inventory
  complete.
- `events`: array of events, each with an ASCII `name` and a `fields` array.
  Each field declares `name`, primitive `type` (`string`, `number` or `boolean`)
  and, optionally on numeric fields only, an explicit `unit` identifier string.

The canonical unit identifiers in `KNOWN_LOG_FIELD_UNITS` are `ns`, `us`, `ms`,
`s`, `min`, `h`, `bytes`, `kib`, `mib`, `gib`, `count`, `percent` and `ratio`.
Other valid unit identifier strings are kept unresolved as `unknown-unit-alias`
rather than guessed, mapped or normalized. Units are never inferred from field
name suffixes (such as `durationMs` or `sizeBytes`) or values.

## Output and separation of findings

The result preserves `comparatorVersion`, `beforeSource`, `afterSource`,
`beforeVersion`, `afterVersion` and `evidenceCeiling: 'static_tool'`, and
separates confirmed unit changes from unresolved metadata:

- `changes`: deterministically sorted `field-unit-changed` entries where both
  inventories declare the exact event and field as `number` with different
  known canonical units.
- `unresolved`: deterministically sorted entries for:
  - `incomplete-inventory` (`side: 'before' | 'after'`) when either inventory
    has `complete: false` (in which case `status` is `'inconclusive'` and
    `changes` is empty);
  - `unavailable-unit` when a matched numeric field omits `unit`;
  - `unknown-unit-alias` when a matched numeric field declares a unit string
    outside `KNOWN_LOG_FIELD_UNITS`;
  - `field-type-changed` when a matched field changes between `number` and a
    different primitive type.

Event and field identities are matched exactly and scoped per event. Unchanged
units and non-numeric fields produce no entries. Reordering events or fields
does not change the sorted output, and caller objects are never mutated or
retained.

## Validation and bounds

Both inventories are validated before checking `complete`, so malformed input
always throws a generic `invalid input` error without echoing input values:

- At most 1,000 events and 10,000 total fields per inventory, and at most
  20,000 combined `changes` and `unresolved` entries.
- Duplicate event names within an inventory and duplicate field names within an
  event are rejected.
- `unit` is rejected on non-numeric fields and must match
  `/^[A-Za-z][A-Za-z0-9_/-]{0,63}$/` when supplied.
- Extra properties such as raw log values or payloads are ignored during
  normalization and never retained in the result.

## Offline limits

This helper is a pure declaration comparator. It does not ingest real logs,
retain payloads, convert numeric values, run `promtool` or sandboxed tools,
export telemetry, or claim that tests, drills or load tests ran. The
`static_tool` ceiling is not an attestation that any tool executed. Provenance,
inventory completeness and SignalWatch manifest/tool-pack integration remain
open with their respective owners.
