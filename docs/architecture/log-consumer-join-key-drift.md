# Structured log consumer join-key drift

`compareLogConsumerJoinKeyDrift` checks declared exact equality joins between two
different event types used together by a structured log consumer. It compares
caller-normalized static schema contracts from a `before` and `after` inventory
to detect when two join endpoints that were previously comparable drift apart.

## Semantics

Each consumer declares its `id`, `schemaVersion`, and one or more joins. Every
join names two endpoints with explicit `event` and `path` segment identities
pointing at two different event types. Endpoints are canonicalized in sorted
`(event, path)` order so reversed declarations produce identical diagnostics and
duplicate reversed joins within one consumer are rejected.

An endpoint pair is treated as comparable before the change only when both
endpoints exist in the `before` inventory, are required, are non-nullable, and
share the same supported scalar type (`string`, `number`, or `boolean`). A
diagnostic (`incompatible-join-key`) is emitted only when both endpoints are also
known in the `after` inventory and become incompatible because of:

- `type-mismatch`: the two endpoints no longer share the same scalar type
- `endpoint-became-optional`: either endpoint is no longer required
- `endpoint-became-nullable`: either endpoint is now nullable

Coordinated migrations where both endpoints move to the same scalar type while
remaining required and non-nullable produce no diagnostic. Pairs that were
already optional, nullable, or type-mismatched in `before` are not reported as
newly incompatible. Similarly named events do not match unless their explicit
event names are equal.

## Evidence limits

- This helper is internal to `@ctr/evidence` and does not alter shared exports
  or live execution.
- It checks only declared exact equality joins across two distinct event types
  using static schema evidence (`evidenceCeiling: 'static_tool'`).
- It does not infer undocumented joins, coerce values, inspect sample logs,
  execute external tools, or establish runtime correlation health.
- Only validated metadata (`consumerId`, `schemaVersion`, `event`, `path`,
  scalar type, requiredness, and nullability) is retained in outputs; extra
  caller fields or sample logs are not copied.
- Incomplete `before` or `after` inventories return `status: 'inconclusive'`
  with `{ code: 'inconclusive' }` rather than assuming missing endpoints are
  compatible or removed.
- Input bounds match adjacent evidence modules: 1,000 events, 10,000 total
  fields, 1,000 consumers, 10,000 joins, path depth 8, and 20,000 diagnostics.
