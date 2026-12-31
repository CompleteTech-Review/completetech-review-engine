# ICU argument kind conflicts

`checkIcuArgumentKindConflicts` checks bounded, already parsed FormatJS observations for a named argument used with different kinds on a simultaneously reachable path. The caller supplies unordered compatible kind pairs; no implicit date, time, number or locale conversion policy is assumed. An identical repeated kind is accepted.

The traversal compares arguments in the same message and compares outer uses with uses in nested selector branches. Branch siblings remain mutually exclusive. Each conflict retains the nested selector path to its second occurrence. Duplicate branch selectors make reachability ambiguous and produce inconclusive evidence. Missing parse results and unsupported argument kinds also make the result inconclusive.

Inputs use `FormatJsMessageObservation`; raw message strings are neither accepted nor returned. Diagnostics contain message IDs, argument names and kinds, source locations and selector paths. The validator reuses the FormatJS message, node, depth, argument, branch, character and diagnostic limits. Results are deterministic, carry a validator version, and are capped at `static_tool`; they do not establish runtime formatting behavior or locale-specific coercion.
