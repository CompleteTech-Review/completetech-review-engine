# Tree-sitter transitive impact paths

`compareTreeSitterImpactPaths` joins the caller-extracted import inventory
adapter with `compareArchitectureTransitiveImpact`. It reports newly reachable
direct and indirect callers for a retained target using shortest deterministic
chains. The result remains capped at `static_tool` evidence.

## Revision and trust binding

The caller supplies `expectedBaseRevision` and `expectedHeadRevision`
independently of the two inventory inputs. Both extracted revision identifiers
must match their corresponding expectations. Each graph must be complete and
both snapshots must explicitly be trusted and pinned before any impact paths
are reported. Incomplete extraction retains the adapter's per-snapshot
`incompleteReasons`; untrusted, unpinned, and revision-mismatched inputs return
an incomplete result with no dependency paths.

The retained target must occur in both complete, bound graphs. A missing target
returns `status: 'missing_target'` with the affected snapshot identified, which
is distinct from a successful comparison with an empty dependency list.
Explicit external imports are excluded by the inventory adapter. Ambiguous,
missing internal, unknown source, and unresolved dynamic imports make a graph
incomplete and cannot produce chains.

## Limits and evidence

Each inventory accepts at most 1,000 modules and 10,000 import sites. The
transitive comparator independently accepts at most 1,000 modules and 10,000
edges; adapter projection collapses duplicate edges, so its bounded inventory
also satisfies the comparator edge limit. Names, revision identifiers, and
locations retain the inventory adapter's validation bounds. No source parsing,
parser downloads, source execution, filesystem access, Mermaid rendering, or
runtime validation occurs here. Trusted and pinned are caller assertions and
are not authenticated by this helper.
