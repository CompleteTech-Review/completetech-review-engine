# Structured log consumer pair identity

`compareLogConsumerPairIdentity` compares caller-normalized event contracts,
explicit ordered consumer key fields, and source identity bindings supplied for
producer revisions. It considers every pair of fields in each key. A diagnostic
is produced when both fields are required, non-null and retain the same primitive
type in both contracts; their earlier source identities differ; and their later
source identities are equal. Reordering or swapping distinct source bindings does
not qualify. A pair that already shared one source is treated as a legitimate
repeated input and does not qualify.

Producer IDs match revisions across the two inventories. Bindings are scoped by
producer, event and field, while consumer schema versions and event names remain
separate. Missing bindings do not establish identity and are skipped. If either
event inventory or producer coverage is incomplete, the whole result is
`inconclusive` and contains no pair findings. Malformed declarations, duplicate
bindings, invalid locations and inputs over the implementation limits throw a
generic `invalid input` error. Diagnostics contain consumer and schema identity,
event, ordered field pair, and the two source locations in each revision; source
identity values and log contents are not reported.

This is a static comparison of caller-supplied mappings. It cannot establish that
a binding matches emitted values, discover runtime transformations, prove complete
producer coverage, or observe actual logs. Callers remain responsible for
normalization, source identity quality, revision correspondence and provenance.
The `static_tool` evidence ceiling does not attest execution or runtime behavior.
