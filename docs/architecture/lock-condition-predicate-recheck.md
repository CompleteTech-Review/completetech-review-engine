# Lock condition predicate recheck evidence

`compareLockConditionPredicateRecheck` compares synthetic, caller-normalized control-flow graphs from two revisions. The caller supplies returning condition-wait sites with stable operation, condition, and protected-state identities, predicate-check nodes, guarded-use nodes, and directed edges. The analyzer reports a finding only when an after-revision path from a matched wait return reaches a guarded use without passing a check for that use's exact predicate and protected state, and no such path was present before. It returns a shortest path witness with deterministic lexical tie breaking.

A check of another predicate or another state does not satisfy the guarded use. Early exits do not create a finding unless they reach a guarded use. The caller must mark a graph incomplete when relevant branches, nodes, or edges are missing; incomplete input returns an inconclusive result. Duplicate or malformed nodes, dangling edges, and graphs over the fixed node or edge bounds are rejected.

This is normalized model evidence only. It does not extract source control flow, prove that the supplied graph or identities are complete, establish a runtime race, or treat a wakeup as a successful predicate check. Results remain `model_inferred`; no tool execution, package export, or runtime wiring is added.
