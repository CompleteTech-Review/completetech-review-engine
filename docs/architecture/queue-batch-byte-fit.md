# Queue producer batch byte fit

`compareQueueBatchByteFit` compares caller-normalized snapshots for retained queue and
producer identity pairs. Each entry supplies the configured item count, fixed batch
framing bytes, per-item framing bytes, the declared maximum serialized item bytes, and
an explicit transport byte limit. Estimated batch size is
`fixed framing + item count × (per-item framing + maximum serialized item bytes)`;
fixed framing is counted once. An exact fit is clean. When the individual framed item
fits but the aggregate exceeds the limit, the helper reports a batch-only crossing.
When even one framed item exceeds the explicit limit, it reports a single-item excess.

Only identities retained in both snapshots are compared, using the after snapshot's
configuration. Added or removed identities are outside this comparison. Inputs must be
complete and include maximum serialized item sizes for retained entries. Missing sizes,
incomplete snapshots, or unsafe arithmetic yield an inconclusive result. Inventories are
limited to 1,000 entries per snapshot and identities to 256 characters; malformed or
oversized inputs throw a fixed error. Results are deterministic and capped at
`model_inferred`. They describe a possible worst-case configuration mismatch and do not
show an observed send failure. The caller must provide a byte limit; no provider default
or hidden framing behavior is inferred here.

This check does not parse configuration, serialize items, contact a queue provider, or
change runtime behavior. The declared maximum and framing sizes must be validated by
the caller against the relevant producer and transport contract. A missing or inaccurate
declared maximum can make an otherwise complete comparison misleading.
