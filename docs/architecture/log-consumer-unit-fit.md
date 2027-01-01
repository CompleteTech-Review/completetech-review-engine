# Structured log consumer unit fit

`compareLogConsumerUnitFit` performs an offline comparison of explicit,
caller-normalized measurement units declared by retained structured log
consumers against versioned producer field inventories. Each consumer
requirement names an exact event, a normalized full field path (1 to 8 segments),
an optional `expectedUnit`, optional `conversion` metadata, and source
coordinates. Producer events hold named variants, each with its own
`complete` flag and field list carrying type, optional explicit `unit`, and
source coordinates.

Diagnostics are deterministic (sorted by consumer, event, full field path,
variant, diagnostic code, and reason) and preserve provenance (`validatorVersion`,
`beforeVersion`, `afterVersion`, consumer `id` and `schemaVersion`, and both
consumer and producer source locations). A `unit-mismatch` is reported even when
the JSON field type remains `number`, and is classified as `newly-incompatible`
or `existing-mismatch` relative to the earlier inventory. Multiple consumers of
the same field are evaluated independently, and full path tuples prevent similar
nested or top-level field names from colliding.

A coordinated migration is suppressed only when the consumer supplies an
explicit converter whose `fromUnit` equals the producer's declared unit and
whose `toUnit` equals the consumer's `expectedUnit`. A missing, stale, or
mismatched converter leaves the `unit-mismatch` active and includes the
supplied conversion metadata in the diagnostic.

## Input limits, evidence ceiling, and provenance

Following `log-consumer-contracts.ts`, the comparator enforces limits of 1,000
events, 10,000 fields per inventory, 1,000 consumers, 10,000 requirements, and
20,000 diagnostics, and throws a generic `invalid input` error for malformed or
oversized inputs even when either inventory is marked incomplete. Source paths
must be relative POSIX paths without traversal segments. `static_tool` is the
evidence ceiling; no live check, telemetry query, or test execution is claimed.

## Unsupported cases

- Inferring or guessing measurement units from field names, types, or value ranges.
- Reading sample logs, live telemetry, or runtime payloads.
- Semantic unit equivalence or dimensional conversion arithmetic (for example,
  treating `ms` and `milliseconds` as equal without caller normalization, or
  verifying that a converter's implementation mathematically performs the stated
  conversion).
- Non-numeric field types (`string`, `boolean`), which are skipped for unit
  comparison.
- Partial inventories, incomplete events, incomplete producer variants, or
  missing producer/consumer units, which yield `inconclusive` diagnostics rather
  than guessing compatibility.
- Multi-hop conversion chains or implicit framework-level unit middleware.
- Inventory completeness, consumer retention, and snapshot provenance remain
  caller responsibilities.
