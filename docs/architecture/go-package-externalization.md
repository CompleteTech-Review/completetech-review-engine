# Offline Go package externalization comparison

`detectGoPackageExternalization` compares two bounded, decoded
`GoImportRevision` values from `go-import-graph.ts`. It reports a retained direct
import edge when its importer remains in scope and its target changes from an
in-scope package in the base revision to a declared external dependency in the
head revision. Each importer and target pair appears once, in code-unit sorted
importer and target order, with `static_tool` as the evidence ceiling.

## Supported input

Both revisions must assert `inventory.complete === true` and provide at most
1,000 package observations, 1,000 in-scope paths, 1,000 external dependency
paths, and 10,000 imports. Package paths must be unique and valid; every
in-scope path must have a package observation; scope and external declarations
must be unique and disjoint; and every import from an in-scope package must
resolve to an in-scope or declared external path. A package listing error,
missing package, unresolved import, malformed value, or bound violation makes
the result inconclusive. Duplicate import edges are normalized to one edge.

The comparison requires the exact same importer-to-target edge on both sides.
Removed imports and renamed targets are outside this finding. Edges whose
targets were already external in the base are also outside it. The importer
must remain in scope in both revisions, and the target must be in scope in base
and external in head.

## Limits

This is a comparison of caller supplied inventory and scope declarations. It
does not run Go, invoke `go list`, download modules, infer package contents,
verify inventory provenance, or establish that external dependency contents
are unchanged. It emits descriptive `static_tool` evidence only and makes no
claim that a tool ran. Upstream collection and trusted provenance remain the
responsibility of the caller and tool integration owners.
