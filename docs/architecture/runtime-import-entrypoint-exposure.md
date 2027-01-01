# Runtime import exposure from retained entrypoints

`compareRuntimeImportEntrypointExposure({ base, head })` compares two offline
inventories. Each supplies `modules` and source-located `edges` as in
[import runtime cycle promotion](import-runtime-cycle-promotion.md), plus a
boolean `complete` and an explicit `entrypoints` array. Only entrypoints listed
in both snapshots participate. Duplicate entries count once in the comparison.
Empty inventories and empty entry sets are valid.

## What an exposure means

A pair of modules has a runtime edge if any reference from the importer to
the target has `usage: 'value'`. A promotion requires only `type` references
in base and at least one `value` in head. Mixed base references already count
as runtime imports.

For each retained entrypoint, the comparison walks all base runtime edges.
It then walks head runtime edges whose importer and target formed an import
pair in base. This excludes paths that depend on new modules or newly added
imports. Each target reached by the second walk and missed by the first has
at least one promotion on every eligible route. Any previous runtime path
from that entrypoint suppresses the report, even if longer or since removed.
Other entrypoints are assessed independently.

For example, suppose `app` imports `bridge` at runtime, `bridge` imports
`lib` only for types, and `lib` imports `leaf` at runtime. Promoting
`bridge → lib` exposes both `lib` and `leaf` to `app`. If `app` already
imported `leaf` directly, only `lib` is reported.

`exposures` are ordered by entrypoint then target. Each `witness` is a shortest
eligible head path. Breadth-first traversal visits each module once per walk
and records one predecessor, including in cycles. Sorted neighbors break ties
by the full path in code-unit order. `promotedEdges` lists all promotions on
that path in traversal order. Locations come from head value references,
deduplicated and sorted by file, line and optional column.

## Limits and evidence

A false completeness flag returns `inconclusive` with `incomplete-input`.
Complete inventories must list each module once and resolve all entrypoints
and edge endpoints locally. Each allows up to 1,000 modules, 1,000 entrypoint
records and 10,000 references, counting duplicates before normalization.
Module and file names use the same safe relative identifiers as cycle promotion
(up to 512 characters). Lines and optional columns are integers from 1 to
1,000,000. Malformed, sparse, unresolved or oversized complete inputs throw
`invalid runtime import entrypoint exposure input`. If the combined count of
witness module names and cited locations exceeds 1,000,000 across reports,
the result is `inconclusive` with `output-limit`. Neither inconclusive result
includes partial exposures.

The internal adapter returns a version and a `static_tool` evidence ceiling.
Callers must establish inventory provenance, completeness, stable module
identities, entrypoints, usage kinds, coordinates and any tool execution.
The comparison does not parse or compile code, resolve renames, infer dynamic
imports, model bundling or establish actual runtime execution. It cannot
attribute paths that require both a promotion and an added edge. Sandbox
integration and verification of matching evidence remain separate work.
