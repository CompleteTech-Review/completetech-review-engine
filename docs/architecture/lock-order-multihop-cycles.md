# Lock order multi-hop cycle evidence

`findLockOrderMultihopCycles` examines a caller-normalized lock-order observation
set offline. An observation supplies a directed held-lock to next-lock edge, an
actor, and a repository-relative source location. A finding is a closed witness
of at least three distinct locks; each edge retains the actor and location that
supports it. At least two distinct actors must occur in the witness.

The helper collapses exact repeated observations, finds strongly connected
components, and searches each cyclic component in stable lock and edge order. It
returns at most one witness per component and never enumerates all possible
cycles. Input is limited to 2,000 observations, the search to 50,000 edge steps,
and output to 100 witnesses. `searchTruncated` is true when a bound prevents the
search from considering all work; any cycles beyond the returned findings may
be omitted. Different actors are required somewhere in the witness, not on every
edge.

Lock identities are compared exactly as supplied; normalization and alias
resolution belong to the caller. Malformed identities, locations, or line
numbers are rejected. The `complete` flag describes the observation set, while
`searchTruncated` separately describes analysis bounds. Evidence is always
`model_inferred`: an observed order cycle does not establish runtime scheduling,
simultaneous lock ownership, or that a deadlock occurred. Cycles involving only
one actor, direct two-lock inversions, and cycles not reached within the search
budget are outside the supported subset.
