# Browser fallback guard fit

`checkBrowserFallbackGuardFit` checks caller-normalized branch selections for
declared feature usages against exact browser/version targets and one pinned
support table revision. Each selection names a usage, target, branch (`primary`
or a declared fallback path), and the same table revision as the input. Duplicate
choices for one usage and target are rejected. A selected branch is supported
only when all of its required features are supported, incompatible when a known
unsupported requirement is present, and unresolved when evidence is incomplete,
partial, flagged, unavailable, or tied to a stale table revision.

When a selected branch is incompatible, the result lists separately supported
fallback paths for that same usage and target. Composite paths retain a
diagnostic for every requirement, so an unsupported member cannot be hidden by
supported members. Unknown branch decisions are not inferred: the caller must
provide selections explicitly.

This checker does not execute feature probes or resolve Browserslist online. It
consumes the caller's normalized selections, targets, usages, and offline table;
it does not change target policy or establish runtime behavior. Results are
`static_tool` evidence.
