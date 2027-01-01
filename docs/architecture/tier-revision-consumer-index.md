# Tier revision consumer index

`buildTierRevisionConsumerIndex` in `packages/model-registry/src/tier-revision-consumer-index.ts`
builds reverse membership lists from a `TierScopeReadbackSnapshot`. Its mapping
view groups exact mapping ID and version pins; its model view groups exact model
ID and version pins. Every membership retains the agent, tier, explicit source
scope, pool ID and version, and primary or fallback position. Repeated model
revisions across agents remain separate consumer entries, and two revisions of
one ID remain separate index entries.

The function rechecks the existing per-agent pool independence rule and rejects
conflicting content for a repeated mapping revision or model revision. Callers
must obtain the snapshot through `validateTierReadback`; this index does not
resolve scope precedence, establish inventory authority or freshness, authorize
callers, activate mappings, or write audit history. Its tests use synthetic
readback data and do not establish production wiring or live registry behavior.
