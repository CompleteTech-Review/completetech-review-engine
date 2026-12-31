# Offline import runtime cycle promotion

`analyzeImportRuntimeCyclePromotions` accepts complete before and after snapshots
containing an explicit module list and source located import references. Each
reference is marked `type` or `value`; an importer to target edge appears in the
runtime projection when at least one `value` reference exists. Thus mixed type
and value references stay runtime visible. The adapter passes these projections
to `compareImportCycles`, retaining its deterministic component status and real
cycle witness.

A promoted edge is an edge whose base references were type only and whose head
references include a value use. Promoted edges are reported only for newly
runtime cyclic components and only when both endpoints are members of that
component. A new module or a new value edge without a prior type reference is
not called a promotion. The returned source locations are caller supplied,
deduplicated, and sorted by file, line, and column.

Module and file names are bounded safe relative identifiers (up to 512
characters); snapshots contain at most 1,000 unique modules and 10,000 edge
references. Coordinates are positive integers up to 1,000,000. Every importer
and target must be listed in its snapshot, so unresolved imports are rejected.
Malformed, sparse or oversized data fails with a fixed error and is not copied
to output. Empty module lists and edge inventories are valid complete inputs.

This is a deterministic `static_tool` evidence adapter over bounded offline
inputs. The caller supplies complete inventories, usage kinds, source
coordinates, and consistent module identities. It does not run a parser, infer
language specific type/value usage, resolve imports, authenticate inventory
provenance, or claim that a tool ran. These evidence boundaries remain for the
integrating owner to establish.
