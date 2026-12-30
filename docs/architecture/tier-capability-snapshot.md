# Offline pinned tier capability snapshot

`validateTierCapabilitySnapshot` is an internal offline composition of
`validateTierReadback` and `validatePinnedTierCapabilities`. Before it starts the
first asynchronous mapping read, it copies the tier alias map, each alias's nested
capability flags, every tier requirement and its capability list, and the
independence vendor pairs. The same copied vendor pairs are used by both validators.
Readback also captures the explicit mapping pins and trusted inventory before its
first store read.

The result combines the frozen versioned readback and the successful alias and
capability validation from those captured values. Changes to caller-owned maps,
records or arrays while the store is reading cannot alter this validation. Every
member is checked, including later fallbacks: canonical identities cannot be reused
across tiers even if their provider fingerprints differ, and required vendor
independence applies to all candidates.

The caller must supply trusted tenant pins, model inventory, alias assignments,
capability flags, per-tier requirements and applicable vendor-independence policy.
The store supplies the pinned mapping records. This helper does not establish the
authority or freshness of those sources, choose a model, route a request, write
registry state or activate a model.
