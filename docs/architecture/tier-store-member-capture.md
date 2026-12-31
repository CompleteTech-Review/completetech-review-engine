# Tier store member capture

`validateTierReadback` validates a bounded member count from the stored mapping,
then reads only those indexed array entries. Each member's model ID and version
are captured once and that exact pair is used for duplicate detection, trusted
inventory lookup, independence validation, and the frozen result. The stored
array's iterator is not used, so an alternate iterator cannot add members beyond
the validated count.

This keeps the persisted pool order and member order intact while preventing a
changing store projection from resolving one model and returning another pin.
Sparse arrays, oversized pools, repeated exact pairs, and aliases that resolve to
the same reviewer identity across deep and verifier pools remain rejected.
