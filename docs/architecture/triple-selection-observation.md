# Triple consensus selection observation

`runTripleConsensusSmoke` validates tier selections before invoking any turn and
again after all turns settle, before evaluating consensus. Each check calls
`input.select()` once, requires a three-element array, reads each array slot
and its `tier`, `modelIdentity`, and `providerFingerprint` properties once into
a plain snapshot record, and checks that the snapshot contains exactly one
`deep`, one `verifier`, and one `third` entry before passing that same snapshot
to `validateIndependentVotes`.

Because tier coverage and vendor independence now inspect the same copied
snapshot rather than searching the original array before copying, getter or
proxy-backed tier mutations during a single check cannot split coverage from
independence validation. Both checks canonicalize the snapshot by tier name, so
reordering selection objects with identical bindings across the two checks is
accepted, while any changed binding (including a `providerFingerprint` change
during delayed turn completion) fails before consensus is evaluated. Invalid
initial selections fail before any turn callback is invoked, and invalid final
selections fail after settlement without producing consensus. Existing vote
capture, distinct-result-object, completion-order, and consensus semantics are
unchanged.

## Limits

This remains an offline synthetic fixture using caller-supplied, synthetic
vendor selections and stubbed turn handlers. It does not authenticate provider
authority, resolve canonical model identities, prevent transient substitutions
that happen and revert between the two `input.select()` calls, enforce
production gate policies, or run live providers or durable execution. Owner
approval of the three independent vendor routes, their data and spend terms, and
the gate outcome when any approved vote is unavailable remains open.
