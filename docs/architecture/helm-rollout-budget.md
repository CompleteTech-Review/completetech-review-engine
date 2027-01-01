# Offline Helm rollout budget evidence

`assessHelmRolloutBudget` checks caller-normalized Deployment settings against a
single `projectHelmRenderInventory` result. Each normalized Deployment carries
its template path, document index and resource identity; all coordinates must
match exactly one projected resource. Findings and diagnostics inherit the
projection's chart name, version, render revision and source coordinates.
Incomplete or failed renders produce `render-unavailable` diagnostics.

The check considers only `apps/v1` Deployments using `RollingUpdate` when both
`maxSurge` and `maxUnavailable` are explicitly present. Missing settings are
omitted because Kubernetes defaults are outside this check. Integer values are
bounded from 0 through 1,000,000. Percentages must be whole decimal values from
`0%` through `100%`. Mixed integer and percentage units produce
`mixed-budget-units`; malformed or out-of-range values produce
`invalid-budget-value`. Non-rolling strategies produce `unsupported-strategy`.

Percent `maxSurge` rounds up and percent `maxUnavailable` rounds down using the
explicit replica count. Replica counts are bounded from 0 through 1,000,000.
The `explicit-zero-rollout-budget` finding is emitted only when both configured
values are literal integer zero. Small percentages that calculate to zero are
reported as calculated observations and are not confused with that forbidden
explicit pair. A missing side does not trigger a finding or supply an inferred
default.

The result contains only chart and resource identifiers, revision, source
coordinates, compact calculated counts and fixed diagnostic codes. It never
copies manifest bodies. Inputs are capped at 10,000 deployments, and identity
and template path validation follows the render inventory's restricted formats.
All results have a `static_tool` evidence ceiling. This helper does not run
Helm, authenticate or establish tool execution, inspect a cluster, predict a
rollout stall, or describe deployed behavior. The caller remains responsible
for authenticating the normalized data and its chart/revision binding.
