# Routing floor to fusion allocation

This offline fixture connects [`evaluateRoutingFloor`](../../packages/core/src/routing-floor.ts)
to [`allocateFusionCalls`](../../packages/core/src/fusion-call-allocation.ts) using the
floor's actual resolved mandatory list. Synthetic policy, condition and linked issue
inputs share one repository, pull request and head. The resulting requirements are
passed intact to allocation; no provider call or runtime wiring is involved.

The fixture includes catalog agents 09 (`data-guard`), 10 (`threat-sentinel`) and
11 (`trust-keeper`) alongside condition, policy and linked-issue requirements. It
checks that every protected or mandatory identity receives one dedicated allocation,
while compatible eligible peers can share a low-risk call. The supplied compatible
group is explicit and covers the included identities; allocation does not infer group
compatibility. Permutations preserve the floor and selection order determines call
member order. A second effective policy snapshot makes a previously eligible peer
mandatory and verifies it becomes dedicated. Removing a required identity from the
selected manifests rejects the allocation.

This demonstrates the pure routing-to-allocation contract only. It does not resolve
policy or manifests, establish compatibility for production groups, execute calls,
or prove live runtime enforcement.
