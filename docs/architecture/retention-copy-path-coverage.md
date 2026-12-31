# Retention copy path coverage

`assessRetentionCopyPathCoverage` reviews an explicit, caller supplied graph of asset copies for one repository revision. It traverses from one root, visits each asset once, and calls `assessRetentionPathCoverage` for the reachable assets. Every copy therefore needs its own retention declaration and deletion path; a source deletion path never covers a replica.

The graph and the underlying observations are bounded to 10,000 combined records. Identifiers use the same bounded, value-free forms as retention path coverage. Cross repository or cross revision edges are not traversed and make the source node's evidence unknown. A reachable asset without a corresponding classified inventory record is also unknown. Incomplete classified or copy inventory keeps absent observations unknown.

Outputs are deterministic for equivalent inputs and include a version, `model_inferred` evidence level, sorted reachable nodes, and shortest witness paths (ties use identity order). Nodes with a confirmed missing declaration or deletion path appear in `witnesses`; nodes whose evidence is incomplete or conflicting appear separately in `unknowns`. The function does not expose data values, decide retention periods, prove that declarations or paths are effective, access a repository, or perform deletion. Completeness remains the caller's assertion.
