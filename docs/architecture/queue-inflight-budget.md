# Offline queue-wide in-flight budget review

`reviewQueueInflightBudget` compares caller-normalized consumer allocations with an explicit queue-wide in-flight limit. It is an internal helper in `@ctr/evidence`; it makes no broker requests and does not inspect manifests.

Allocations are grouped only when queue scope, queue name, and revision match the limit. A unique allocation is identified by queue, consumer group and name, and replica. Exact repeated records count once. Conflicting records for one allocation make the total uncertain. Finite per-consumer prefetch is multiplied by concurrency and replica count using `BigInt`; totals above the safe integer range remain exact overflow values. Unlimited stays distinct from unknown.

The result lists each contributing group and allocation, the queue-wide limit and its source location, and a total status. Missing or unknown inputs, incompatible units or semantics, and shared connection or channel identities preserve uncertainty rather than producing an additive total. A reported excess is based only on the normalized observations supplied by the caller.

This review is separate from drain throughput and batch byte capacity. It does not infer broker defaults, estimate backlog, establish runtime capacity, or prove workload behavior.
