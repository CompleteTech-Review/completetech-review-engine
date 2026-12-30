# Structured log field cardinality

`compareLogFieldCardinality` compares caller-normalized structured log
contracts by exact event and field name. Each field declares its cardinality
(`single` or `repeated`) separately from its element type (`string`, `number`
or `boolean`), requiredness and nullability. Cardinality does not imply
optionality or nullability.

For matching event and field identities in two complete inventories, the
comparator reports `changed-cardinality` when cardinality changes and
`changed-element-type` when the element type changes. Both diagnostics may be
reported for one field. Additions, removals and ordering changes are ignored;
matching field names in different events are independent. Diagnostics sort by
event, field and code. Inputs are bounded to 1,000 events and 10,000 fields per
contract. Duplicate identities, malformed declarations and inputs beyond the
bounds throw `invalid input`.

Inventories explicitly marked `incomplete` or `conflicting` return
`status: 'inconclusive'` with a side-specific diagnostic and retain both
contract versions. Outputs carry an `evidenceCeiling` of `static_tool`, which
does not attest that a tool ran. The helper compares declarations only: it does
not ingest log values, execute tools, infer an incident or claim that tests,
drills or load tests ran. Callers remain responsible for authenticating and
binding normalized inventories to the intended revisions and for declaring
their status accurately.
