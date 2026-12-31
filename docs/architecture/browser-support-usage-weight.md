# Weighted browser support usage

`measureBrowserSupportUsageWeight` compares normalized support observations for
one fixed browser version cohort and one required feature set. Each cohort entry
has a nonnegative safe integer weight. The sum of those weights is the shared
denominator; the helper does not convert weights to percentages or choose a
release threshold.

A target version is affected on a side when at least one required feature is
definitively `unsupported`. It is unaffected only when every required feature is
`supported`. `partial`, `unknown`, and a missing observation make a target
uncertain unless another required feature is definitively unsupported. A target
appears at most once in each result bucket, regardless of how many unsupported
features it witnesses. Newly affected and recovered targets require definitive
opposite states. A target with an uncertain state on either side is unresolved.
Targets that remain definitively affected or unaffected do not represent a
transition and are omitted. Zero-weight targets do not contribute weights or
witnesses.

Browser and version strings are matched exactly. Duplicate target versions,
duplicate required features, duplicate observations, observations outside the
declared cohort or feature set, sparse arrays, invalid weights and oversized
inputs are rejected with `invalid normalized input`. Results and feature
witnesses are sorted deterministically and caller inputs are not changed.
Inputs are bounded to 1,000 targets, 1,000 required features, and 10,000
target-feature combinations and observations per side.

`static_tool` is reported only when a bounded table revision is supplied and
every target-feature pair has an observation on both sides. This provenance is
an evidence ceiling for caller-normalized offline data; the helper does not
authenticate the support table, verify tool execution, resolve browser targets,
or establish that feature inventories are complete. Missing, partial, and
unknown observations remain uncertainty in the comparison. No compatibility
data is fetched, and this internal helper does not change package exports,
execution, UI, or policy.
