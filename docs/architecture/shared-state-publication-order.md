# Shared state publication order

`compareSharedStatePublicationOrder` compares caller-normalized control-flow graphs for the same identified objects before and after a change. It operates offline: it does not parse code, infer aliases, execute workloads, contact GitHub, or demonstrate a race.

Each graph supplies an object identity, required fields, an entry node, bounded nodes and explicit successor edges. Nodes list the required fields initialized by that step and may identify a publication site with its source location. Object identities are authoritative, so two objects with the same field names remain independent. The caller must provide consistent object and site identities in both graphs.

For each reachable node, the checker computes fields initialized on every reachable path from the entry. A field is definite at a publication node only when every predecessor path has initialized it. Loop back edges participate in this fixed-point calculation. Unreachable publication sites do not contribute evidence. A finding requires the same object and publication site in both complete graphs and a required field that was definite before but is no longer definite after; fields and findings have deterministic ordering.

Incomplete graphs, unresolved aliases, and changed required-field inventories are inconclusive for that object. Invalid or over-limit normalized inputs are rejected. Findings retain supplied locations and `model_inferred` attribution. These results describe guarantees in the caller's graph model; they do not establish a concurrent execution or a demonstrated race.
