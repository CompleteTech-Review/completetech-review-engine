# Offline Go package impact adapter

`compareGoPackageImpact` adapts two decoded Go package inventories to the internal
`compareArchitectureTransitiveImpact` comparator. The caller supplies the selected
target explicitly. Each revision independently supplies a complete inventory, its
in-scope package paths and its known external dependencies. Only in-scope package
rows become graph nodes; known external imports are omitted. Every other import
must resolve to an in-scope package in that same revision.

The result includes in-scope packages present in both revisions that newly reach
the target in head. Direct and indirect callers carry shortest real import chains;
lexical ordering selects a stable witness when paths have equal length. Cycles do
not repeat nodes in a chain, and removed edges do not count as new impact. An
incomplete inventory, package error, unresolved import, malformed or duplicate
identity, inconsistent scope, or input beyond the shared 1,000 package and 10,000
import bounds produces an inconclusive result.

This is static graph evidence with a `static_tool` ceiling. It consumes decoded
observations and neither runs Go nor resolves modules, extracts source imports,
proves inventory completeness, authenticates provenance, or establishes that a
tool ran. Go execution, package exports and live evidence integration are outside
this adapter's boundary.
