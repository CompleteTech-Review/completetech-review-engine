# Cache key partition loss

`compareCacheKeyPartitionLoss` compares caller-normalized cache key definitions by cache identity, operation identity, and variant identity. For each retained variant, it reports a required dimension only when that identifier contributed to the prior key or its enclosing partition and contributes to neither in the current definition. Component order does not affect the comparison, and each variant is evaluated independently.

Inputs contain identifiers only. The helper does not receive sample values, inspect source code, access a live cache, or establish cache behavior. A caller must supply stable identities and complete normalized declarations. Omitted or failed inventories and unresolved dynamic composition return `incomplete`, with no partial diagnostics. Malformed or oversized inventories are rejected. Results are deterministic and evidence is capped at `model_inferred`.

The comparison does not detect dimensions that were already absent from the prior key and partition. It also cannot infer hidden partitioning or dynamic key behavior that the caller did not declare. A clean result means only that no previously contributing required identifier was removed from the supplied normalized definitions.
