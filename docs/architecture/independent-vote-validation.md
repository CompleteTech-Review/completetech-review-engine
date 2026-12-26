# Independent vote validation

`validateIndependentVotes` checks a complete set of resolved vote selections. Each
selection names a unique tier, a canonical underlying model identity, and a provider
fingerprint. Duplicate canonical model identities are rejected even when aliases,
revisions or providers differ. Preset-supplied vendor pairs must name two present,
different tiers with distinct fingerprints. Missing or malformed identities fail
validation. With no vendor pair, distinct models from one vendor are permitted.

These identities and preset requirements must come from trusted authoritative
resolution, not workflow input. The caller must establish a canonical model identity
that equates all aliases and routes to the same underlying model. The current
registry stores model aliases and vendor fingerprints but has no such canonical
identity authority. The tier store also records pools rather than selected models;
the workflow parser does not resolve presets or run consensus. Therefore this
component is not yet an admission or vote-counting gate. A future interpreter must
resolve every selected model and preset from the authorized tenant snapshot, invoke
this validation before admission and again on any selection change, and prevent
unvalidated votes from counting. It must fail closed when identity is unknown.
Validation alone does not establish tenant authorization, model availability, or
provider activation.
