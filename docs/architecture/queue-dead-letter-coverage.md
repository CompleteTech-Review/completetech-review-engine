# Offline queue dead-letter coverage review

`reviewQueueDeadLetterCoverage` compares caller-normalized queue settings with explicit caller requirements for one reviewed head. A queue identity is its scope and name; all settings and requirements must share one revision. The caller supplies source file references, an inventory, whether that inventory is complete, whether a route is required for each queue, and optional maximum delivery limits.

The review reports a missing required route when its setting is absent or explicitly has no route. It reports a route to the source queue separately, and reports an unresolved destination only when the caller marks the destination inventory complete and the destination is absent from it. A configured delivery limit is reported only when it exceeds the supplied maximum; equality is accepted. It also detects cycles in configured route chains. Traversal is bounded by the maximum of 1,000 normalized queue settings.

Findings preserve queue identity, revision, the relevant source file and optional line, the reviewed head SHA, and `model_inferred` evidence. Duplicate queue settings or requirements and mixed revisions are rejected as conflicting input. No route requirement, delivery maximum, provider default, or inventory completeness is inferred.

This is an offline review of caller-provided normalized data. The caller is responsible for binding the data and inventory completeness to the reviewed head. The review does not connect to a broker and does not establish that messages were delivered, retried, or failed at runtime.
