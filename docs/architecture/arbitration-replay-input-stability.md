# Arbitration replay input stability

`verifyArbitrationBatchReplay` captures the original batch scope and the bounded
retained record input synchronously when verification is invoked, before replay
evaluation yields. The evaluator already snapshots the original batch before it
awaits its recorder; replay comparison also keeps that scope snapshot for
foreign-versus-extra classification.

Retained rows are inspected through own property descriptors and canonicalized
with the replay comparator's existing JSON rules. The verifier stores only inert
JSON values from those rows. Accessor properties, sparse rows and values outside
the accepted canonical JSON shape remain invalid; arrays above the record limit
are rejected without copying their contents. Mutations, replacements or appended
rows after invocation therefore cannot alter the receipt being checked. Ordinary
JSON persistence round trips retain the existing comparison behavior, including
object-key order independence and omitted undefined object properties.

This is an invocation-time consistency guarantee for the supplied in-memory
values. It does not authenticate the batch or record store, establish when a
record was originally written, or change arbitration policy or persistence.
