# Pinned tier capability validation

`validatePinnedTierCapabilities` composes an already validated
`TierReadbackSnapshot` with independently trusted alias and capability data. Alias
records are keyed by `tierInventoryKey(modelId, modelVersion)`, so each exact
versioned pool member is resolved separately. Their canonical model identity and
provider fingerprint must match the values captured by readback.

Callers provide one explicit capability requirement for every tier. Each tier's
requirements apply to all members in readback order, including every fallback.
The validator sends the union of those requirements through
`validateAliasPoolMapping`, which combines requirements for aliases shared across
tiers and reports missing aliases or capabilities with model and capability
details. Reusing one alias for two distinct revisions is rejected as ambiguous.
Missing tier requirements and alias records also produce tier or exact revision
diagnostics.

The readback snapshot must come from `validateTierReadback`; alias assignments,
capability flags, vendor pairs, and required capabilities must come from trusted
independent sources. Matching identity and fingerprint values confirm consistency
between those sources, but do not establish that either source is authoritative.
This is an offline consistency check only: it does not fetch provider data, choose
or route a model, resolve policy precedence, authorize activation, or activate a
model. Operators still need to determine the authoritative alias and capability
inventory and the effective per-tier requirements.
