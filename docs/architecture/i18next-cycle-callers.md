# i18next cycle caller comparison

`compareI18nextCycleCallers` compares caller supplied before and after graphs by
running each through `analyzeI18nextNestingCycles`. It reports retained keys
outside after-graph cycles that could not reach a before-graph cycle and can
reach an after-graph cycle. A key already able to reach any prior cycle is not
reported, even when it gains another route.

Each exposure contains the caller, one shortest route to the reached cycle, and
the cycle's closed witness rotated to begin at the route endpoint. Key identity
is the full tuple of locale, namespace, and key path segments. Dotted segments
remain literal segments. Sorted graph traversal makes results stable when keys
or edges are reordered. New cycle members are not caller exposures.

If either graph has dynamic references, unresolved targets, or an incomplete
inventory, the result is `uncertain` and contains no exposure claims. The
comparison does not execute translations, parse raw resources, or infer
i18next fallback configuration. It describes only the supplied static graphs.
The underlying cycle analyzer enforces input bounds; emitted exposures and
paths are also bounded.
