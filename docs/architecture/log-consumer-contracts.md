# Structured log consumer contracts

`compareLogConsumerContracts` compares caller supplied consumer requirements with
two versioned `StructuredLogContract` inventories. A requirement names its event
and field and says whether the consumer needs a guaranteed non-null value. A
consumer that tolerates null is retained in the input but does not cause a
non-null guarantee diagnostic.

For a retained consumer, a field is guaranteed non-null only when its declaration
is both required and non-nullable. Complete inventories distinguish a missing
event, a missing field, and a present field whose declaration does not provide
that guarantee. A mismatch in the earlier inventory is marked `existing-mismatch`;
one introduced by the newer inventory is marked `newly-incompatible`. Consumer
identifiers and schema versions are copied into each diagnostic. Requirements are
scoped to the event, so same-named fields on other events are independent, and
multiple consumers of one field receive separate results.

If either inventory is partial, the result is `inconclusive`: absent events or
fields cannot be treated as missing. Malformed input and inputs over the limits
of 1,000 events, 10,000 fields, 1,000 consumers, 10,000 requirements, or 20,000
diagnostics throw a generic `invalid input` error. Inputs must be caller-normalized
declarations and explicit consumer expectations; the comparator does not infer
expectations, collect sample logs, inspect telemetry, run tools, or access shared
services. `static_tool` is the evidence ceiling and does not claim a live check
or test execution. Inventory completeness, consumer retention, and snapshot
provenance remain caller responsibilities.
