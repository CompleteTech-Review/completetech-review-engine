# Queue redrive cycle review

`compareQueueRedriveCycles` compares two caller-normalized snapshots of queue dead-letter routes. A queue identity is the pair `(scope, name)`, so equal queue names in separate namespaces remain separate graph nodes. A configured destination is an edge only when its scoped target is present in that snapshot; self-routes and multi-queue loops are cycles, while queues that feed a loop are not part of the cyclic component. Each reported component includes a deterministic closed witness path.

The snapshots are bounded to 1,000 queues each, and traversal is iterative. Cycles present in the head are classified as existing when the same component was observed in the base, uncertain when the base was incomplete or contained external, unresolved, or absent targets, and new otherwise. Known cycles remain reportable alongside incomplete evidence. Results are ordered deterministically and use `model_inferred` evidence.

This internal helper operates only on caller-normalized settings. It does not fetch broker configuration, interpret provider defaults, or determine whether a broker accepts, publishes, or delivers messages to a route. External and unresolved destinations are treated as unknown; no broker behavior is inferred. Callers remain responsible for identity normalization, evidence provenance, and snapshot completeness.
