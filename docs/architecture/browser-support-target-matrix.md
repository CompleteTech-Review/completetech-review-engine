# Browser support target matrix

`checkBrowserSupportTargetMatrix` rolls the primary and declared fallback checks
from `checkBrowserFeatureFallbacks` into an inventory grouped by the exact
`(browser, version)` tuple. It consumes caller-normalized feature uses, resolved
targets and a supplied support table. Results carry `static_tool` provenance and
the table revision; this code does not extract features, resolve targets, fetch
data or run a browser.

For each usage and target, a supported primary or any fully supported fallback
means that the usage has a supported path. A fallback path is supported only
when all of its required features are supported. A usage is incompatible only
when its primary and every fallback path are known incompatible. When there is
no supported path and at least one candidate is partial, unknown, missing, or
invalidated by a stale expected table revision, the usage is unresolved.

Each usage location is counted once per target even if multiple fallback paths
have unsupported requirements. Distinct source lines remain distinct entries,
including repeated uses of the same feature. `incompatibleUsages` and
`unresolvedUsages` retain the feature and source coordinates; unresolved entries
also retain unknown table observations separately in `unknown`. Browser and
version remain paired in each target row. `lackingSupportedPath` is true when
either count is nonzero.

Exact duplicate targets are evaluated once. Output target rows, usage locations
and diagnostics are sorted to make results stable when input order changes.
Callers remain responsible for binding normalized inputs and supplied table data
to trusted sources. The result is static evidence and does not prove that a
fallback is selected or works at runtime.
