# Comprehensive specialist cost bound

The offline Comprehensive smoke runner exercises each specialist's declared
`maxCostMicrousd` as a per-specialist ceiling. A handler may return the legacy
`string[]` evidence result, which remains supported and is explicitly unmeasured.
For measured fixtures, a handler returns `{ evidence, costMicrousd }`; the cost
must be a nonnegative safe integer and must not exceed that specialist's pinned
ceiling. Malformed, negative, unsafe, or over-ceiling results fail the specialist,
which prevents the finish node. Missing required evidence also fails work even
when its measured cost is within the ceiling.

The ceiling is captured from the selected specialist before calling the handler,
so changing the request object cannot raise the limit. Branches may complete in
any order, while ledger records remain in deterministic sorted batch order. The
graph still includes all distinct applicable and mandatory identities, and finish
still depends on every specialist.

This is simulated fixture accounting only. It does not measure provider billing,
enforce a total workflow budget, reserve spend, or enable a preset. Evidence-only
fixtures do not imply zero cost. The runner still relies on caller-supplied
applicability, mandatory identities, evidence and measured fixture results; it
does not attest their provenance or represent a live review.
