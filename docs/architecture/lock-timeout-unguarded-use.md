# Lock timeout unguarded use evidence

`compareLockTimeoutUnguardedUse` compares caller-normalized control-flow graphs before and after a change. Acquire nodes identify an operation and lock; outgoing edges must say `success` or `timeout`. Success adds that exact lock to the path state, timeout leaves the state unchanged. Release nodes remove their exact lock. Access nodes declare the operation and every lock required to protect that access.

The traversal keeps success and timeout paths separate through retries, joins and shared suffixes. A finding identifies a newly reachable access and missing required lock, with a shortest reproducible node path and the outcome for each traversed edge under deterministic edge ordering. A timeout exit with no route to protected access produces no finding. The comparison key is operation, access node identity and required lock, so an already affected access is not called newly affected.

Inputs are limited to 2,000 nodes, 20,000 edges, 256 characters per identity, 64 required locks per access, and 100,000 distinct `(node, held-lock-set)` states per graph. Incomplete inventories or a state-budget exhaustion return `inconclusive`; malformed nodes, outcomes, duplicate identities and dangling edges are rejected. Outputs retain `model_inferred` evidence.

This helper consumes normalized caller input only. It does not extract control flow, execute reviewed code, prove lock identity or inventory completeness, or reproduce a race. The path is a witness in the supplied model, not evidence of a runtime interleaving. It remains internal to `@ctr/evidence` and is not exported from the package entry point.
