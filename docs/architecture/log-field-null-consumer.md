# Nested log field null consumer contracts

`compareLogFieldNullConsumers` compares explicit reader requirements with two
caller supplied nested inventories. Declarations follow the structured-log
nested-fields shape and add an explicit `nullable` boolean to every field.
Requirements use caller supplied path segment arrays, so a literal key such as
`a.b` remains distinct from the nested path `a` then `b`.

A retained reader requirement is guaranteed only when its leaf is a required,
non-null primitive. A nullable object anywhere along the path makes the leaf
unreachable for that reader. The diagnostic identifies the reader, schema
version, event and required segment path, and includes the first nullable
ancestor path. A non-null optional object does not create a nullable-ancestor
diagnostic; unchanged declarations under that parent remain unchanged. Readers
that tolerate null are retained as input and produce no guarantee diagnostic.
Each reader requirement is assessed independently. Duplicate declarations,
duplicate requirements, malformed paths and unsupported declarations are
rejected as `invalid input`.

The bounded offline comparison accepts at most 1,000 events, 10,000 fields,
eight field levels, 1,000 readers, 10,000 requirements and 20,000 diagnostics.
If either valid inventory is incomplete, the result is `inconclusive`; absent
declarations are not interpreted as missing. Results use the `static_tool`
evidence ceiling. The comparator does not inspect log values, infer reader
expectations, collect telemetry, execute tools or establish inventory
completeness or provenance. Callers remain responsible for normalized source
contracts and reader retention.

The existing flat `compareLogConsumerContracts` behavior and its inputs are
unchanged. This helper does not close the SignalWatch sandbox and normalizer
integration or decide whether its Tier 0 baseline is model-only; those remain
open with their owners.
