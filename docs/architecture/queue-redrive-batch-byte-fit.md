# Queue redrive batch byte fit

`reviewQueueRedriveBatchByteFit` is an internal offline helper that sizes explicitly configured redrive batches against destination batch count and aggregate byte limits. Each route supplies its revision, source batch count, maximum bytes per record, destination constraints, and source coordinates for both configurations. Metadata overhead is explicitly tagged as `per-record` or `per-batch`; an optional envelope size represents known transport overhead.

For source count `N`, per-record maximum `R`, summed per-record overhead `P`, per-batch overhead `B`, and known envelope size `E`, the exact worst-case batch size is `N × (R + P) + B + E`. The largest fitting count is the lesser of the destination count cap and `floor((destination byte cap - B - E) / (R + P))`, bounded below by zero. When the per-record cost is zero, the byte constraint imposes no additional count bound. Equality fits; a one-byte excess does not. `BigInt` keeps derived values exact, and byte quantities and derived counts are returned as decimal strings.

`overflow: possible` means the computed worst case exceeds the destination byte cap, while the configured count still fits. It does not claim that every actual batch will overflow, since the supplied record value is a maximum. `overflow: guaranteed` means the source count alone exceeds the destination's explicit maximum batch count. If the envelope size is unknown, worst-case bytes and largest fitting count are `null` and the byte result is unknown; an independently guaranteed count overflow is still reported. Routes are independent and sorted by route ID.

Every observation preserves the supplied revision and both configuration source locations and is labeled `model_inferred`. Callers must bind those values to the reviewed configuration. The helper does not infer provider limits or missing envelope sizes, inspect traffic, contact a broker, or change queue behavior. Its bounds cover only the supplied values and do not prove provider serialization details or runtime enforcement.

Focused coverage is in `packages/evidence/test/queue-redrive-batch-byte-fit.test.ts`.
