# Browser operation alternatives

`checkBrowserOperationAlternatives` evaluates each UI operation's explicitly
declared implementation paths for every exact browser and version. It invokes
the compound feature checker on each path's required feature set. Every feature
in a path must be supported, and one fully supported path is enough for an
operation to be supported on that target. Different targets may use different
paths.

The operation is incompatible only when every declared path has at least one
known unsupported requirement. Partial support, flags, missing rows, unknown
rows, conflicting rows, absent table data, and absent targets remain unknown
unless another path is fully supported. Results retain each blocked path's
diagnostics, including source coordinates and the pinned support table revision;
unresolved paths retain their diagnostics as well. An operation with no paths is
unknown.

Inputs contain normalized feature uses, path identities, exact targets and a
caller supplied offline table. Duplicate operation identities and duplicate
path identities within an operation are rejected. Repeated target tuples are
evaluated once. The analysis does not infer fallback reachability, fetch
compatibility data, verify table origin or freshness, or execute UI behavior.
Its evidence level is `static_tool`; a revision string is a claim, not proof of
origin or freshness. Shared exports and live execution are unchanged.
