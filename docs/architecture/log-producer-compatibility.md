# Structured log producer compatibility

`compareLogProducerCompatibility` compares two caller-normalized
`StructuredLogContract` inventories offline. Each inventory includes a `complete`
flag and a versioned list of event and field declarations. Diagnostics compare
only retained events, and identify fields within their event.

When both inventories are complete, the result includes the contract version pair,
`validatorVersion`, `status: 'complete'`, and the `static_tool` evidence ceiling.
Deterministic diagnostics report a field that became newly required, an existing
optional field that became required, and a nullable field that became non-nullable
while retaining its primitive type. The last two diagnostics can both apply to one
field. Optional additions, event or field reordering, removed events, unrelated
same-named fields, and type changes do not trigger these checks.

If either inventory is incomplete, the comparator validates both contracts and
returns `status: 'inconclusive'` with one `inconclusive` diagnostic. Malformed
contracts, duplicate event or field declarations, and inputs exceeding 1,000
events, 10,000 fields or 20,000 diagnostics throw a generic `invalid input` error.

This is an offline declaration comparison. It does not inspect actual emissions,
detect runtime regressions, alter log ingestion, run tools, fetch schemas or send
telemetry. `static_tool` describes the evidence ceiling; it does not claim that a
live check ran. Inventory completeness and snapshot provenance remain the caller's
responsibility.
