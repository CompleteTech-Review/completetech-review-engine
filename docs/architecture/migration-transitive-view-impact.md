# Migration transitive view impact

`compareMigrationTransitiveViewImpact` builds on `compareMigrationViewDependencies`
to trace indirect view dependents of retained views whose base-column dependency
is broken by a migration. It accepts separate before and after inventories of
caller-resolved view-to-view dependencies. An edge means that `view` depends on
`dependsOn`.

Direct `broken-view-column-dependency` diagnostics are returned unchanged. For
each direct diagnostic, the helper walks the reverse graph and reports each
indirect dependent once for that root with a shortest witness beginning at the
broken view. Equal length paths are resolved lexicographically by schema and
view name. Witnesses preserve schema-qualified identities, and each impact
retains the root column and migration source coordinates.

Only view-to-view edges present in both inventories participate. A removed edge
means the downstream definition no longer declares that dependency, so traversal
does not cross it. Cycles terminate through per-root visited tracking. A view
may appear once for each distinct direct root. Impact labels are
`potentially-affected-view`; they do not claim that database execution failed.

The view edge inventories accept up to 10,000 unique edges each. Invalid,
sparse, duplicate or oversized inputs throw. Incomplete inventories are
validated and traversed using their known retained edges, and
`traversalComplete` is false to mark that the impact list may omit dependents.
The bounded traversal also marks the result incomplete if its per-root visit
limit is reached. Column inventory completeness and explicit rename handling
continue to be governed by `compareMigrationViewDependencies`.

The helper is offline: callers resolve the dependency edges and establish their
completeness. It does no SQL parsing, database access or I/O, and is not wired
into runtime execution or UI. Its provenance remains `static_tool`; no database
execution result is inferred.
