# Madge dependency impact

`compareMadgeDependencyImpact` joins the decoded graph adapter to
`compareArchitectureTransitiveImpact`. The caller supplies base and head
`MadgeImportSnapshot` values, an independently chosen target module, and expected
base revision, head revision, and Madge version pins. Both snapshots must be
`static_tool` snapshots whose revisions and tool versions exactly match those
pins. The normalized comparator then validates graph completeness and module
identity and requires the target to exist in each graph.

The result carries the source revisions and the normalized impact algorithm's
validator version and `static_tool` evidence ceiling. New direct and indirect
dependencies include their shortest deterministic witness chains. The fixture
contract is a pair of complete, decoded adjacency maps: every imported module
has a key, empty arrays identify isolated modules, and keys and adjacency order
may vary without changing the result. Fixtures cover new reachability, removed
routes, alternate witnesses, isolated modules, cycles with no new route, and
pin or target rejection. Cycle reporting remains the responsibility of
`compareImportCycles` and is not folded into impact results.

This adapter does not invoke Madge, check out source, prove that a caller
actually ran the pinned tool, or authenticate revision provenance. The caller
must supply trustworthy pins and snapshots. Partial or unresolved decoded maps
are rejected by `normalizeMadgeImportGraph` before they can be compared.
