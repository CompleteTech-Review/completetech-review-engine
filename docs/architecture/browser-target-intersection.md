# Browser target intersection

`assessBrowserTargetIntersection` evaluates declared feature usages grouped into
complete flows against exact browser and version targets. Each usage may name a
primary feature and alternative fallback paths. A fallback path counts only when
every required feature is supported on the same target. Each flow is assessed
independently for each deduplicated target tuple.

A flow is `supported` when every usage has a supported primary or at least one
fully supported fallback. It is `incompatible` when at least one usage has a
definitely unsupported primary and no supported or unresolved fallback
alternative. All other blocked cases are `unresolved`, including partial support,
flags, missing rows, conflicts, absent table data, and a mismatched expected table
revision. Results retain each blocking usage's index, primary diagnostics, and
fallback path diagnostics, so repeated usages remain distinct.

Flows with no usages are `unresolved` because they contain no support evidence.
When no targets are supplied, each flow has a `null` target and is also
`unresolved` because there is no browser target to assess.

The assessment uses the supplied pinned table and the existing browser support
vocabulary. It does not download support data, inspect source code, or run
browsers. Its `static_tool` result assesses declared requirements and does not
prove that application code selects or successfully executes a fallback.
