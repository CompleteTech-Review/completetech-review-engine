# Offline import boundary edge cuts

`findImportBoundaryEdgeCuts` explains when a newly reachable forbidden module
can be disconnected from an entry module by removing a single added import edge.
It compares complete caller-normalized `base` and `head` direct import graphs
against explicit `entryModules` and `forbiddenModules` sets.

Module names follow the same rules and bounds as the adjacent import evidence
helpers: exact case-sensitive safe relative identifiers, at most 512 characters,
with no empty, `.` or `..` path segments. Each graph is limited to 1,000 modules
and 10,000 import entries (including duplicates), and every import target must
have a module record in the same graph. Both `entryModules` and
`forbiddenModules` must be non-empty arrays of at most 1,000 module names that
exist in both `base` and `head`. Duplicate module records, dangling endpoints,
malformed or sparse arrays, empty sets, and oversized inputs fail with the fixed
error `invalid normalized input` without echoing untrusted input. Inputs are
never mutated.

Duplicate edges and duplicate entries in `entryModules` and `forbiddenModules`
are collapsed, and adjacency lists and sets are sorted by code-unit order. A pair
`(entry, forbidden)` is reported only when `forbidden` is reachable from `entry`
in `head` and was not reachable from `entry` in `base`; existing exposure is
excluded even if a shorter route is added, and a module present in both sets is
already self-reachable in both graphs. For each new pair, the helper returns a
shortest directed `witness` path (lexicographically first neighbor order) and
every added edge (`head` edge absent in `base`) whose individual removal breaks
all paths from `entry` to `forbidden` in `head`. Because any single-edge cut
must lie on every path, only added edges along the shortest witness are tested.
Output pairs are ordered by `entry` then `forbidden`, and `singleEdgeCuts` are
ordered by `from` then `to`.

Traversal work across all breadth-first searches is bounded at 50,000 edge
inspections. When that budget is exceeded, the helper stops and returns
`status: 'inconclusive'` with `pairs: []` instead of reporting partial results
as complete.

This helper is explanatory and offline. It does not extract imports, infer
entry or forbidden sets, define architectural policy, suggest automatic fixes,
execute project code, or verify provenance. The result carries only a validator
version and a `static_tool` evidence ceiling, not execution provenance or a
claim that a tool ran. It remains internal with no shared export, manifest
change, CI wiring, UI, or runtime claim.
