# Offline protobuf public import comparison

`diffProtobufPublicImports` compares caller-normalized file inventories from two
revisions. Each file lists all direct `imports` separately from its
`publicImports`; every public import must also be a direct import. An entry
exposes definitions in files reached through one or more public imports.
Ordinary imports do not extend that public visibility. Traversal tracks visited
files, so cycles terminate, and multiple public routes to a target preserve its
coverage.

Definitions carry a stable caller supplied `id`, a defining file path, and an
optional source reference. A loss is reported only for a target visible from a
before entry that is also retained after and no longer visible from any retained
entry. The diagnostic includes the target ID, its deterministic previous path,
and the lexically first prior entry path. Definition source references are
copied when provided. Results retain both caller supplied revision identifiers.

The caller must provide complete file inventories for both revisions to make a
loss conclusion. `incomplete` and `unknown` inventories produce explicit
diagnostics and an `inconclusive` result; no lost targets are asserted in that
case. Unresolved direct imports, duplicate files, definitions, entries, or
edges, definitions pointing outside the inventory, malformed references, and
limit violations are rejected with the generic `invalid normalized input`
error.

Each side is limited to 1,000 files, 10,000 direct import edges, and 1,000
identified definitions. Paths are limited to 512 characters and IDs and
revision identifiers to 128 characters. Output is deterministic, extra input
properties are ignored, and inputs are not mutated.

Every finding carries `evidenceLevel: 'static_tool'`, the evidence ceiling for
this offline comparison. The module does not parse `.proto` files, run `buf`,
fetch files, or verify revision identity. Callers remain responsible for
authenticated extraction and binding inventories to revisions. This comparison
does not make a broad compatibility or release verdict.
