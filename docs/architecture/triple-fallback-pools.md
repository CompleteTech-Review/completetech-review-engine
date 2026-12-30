# Triple consensus smoke with fallback pools

`runTripleFallbackPoolsSmoke` is a package private offline helper that composes
`validateIndependentPools` with `runTripleConsensusSmoke`. It captures the trusted
candidate lists and requires exactly one nonempty pool for each of `deep`,
`verifier`, and `third`. It validates every candidate combination across all three
vendor pairs before the runner can invoke a synthetic turn. Consequently, aliases
in unused fallback members and shared providers between any tiers fail closed.

The helper wraps the runner's selection callback. On both the initial check and the
post-turn check, every selection must match both the canonical model identity and
provider fingerprint of a member in that same tier's captured pool. A safe fallback
is accepted when it was included in that pool. An independently valid selection
outside the pool is rejected. The runner remains responsible for synthetic vote
handling, consensus and replay behavior.

Pools and selections are trusted inputs from an offline caller. This helper does not
resolve or authorize models, define substitution policy, write registry state,
activate providers, or establish that production calls used the reported selection.
It remains internal to `@ctr/model-registry`; it is not exported through the package
entry point. Production authorization and provider activation require separate
owner and engineering decisions.
