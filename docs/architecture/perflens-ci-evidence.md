# PerfLens CI evidence

The existing PerfLens manifest names k6, Lighthouse CI, hyperfine, Criterion.rs,
JMH and profilers at Tier 1. The review contract already limits model findings
to model-inferred evidence; it does not ingest or correlate CI results.

`assessPerfLensCi` assesses a caller-supplied normalized snapshot offline. It
accepts those tools at Tier 1 or 2 from an Action, alert or check run, scoped to
the tenant, installation, repository and head SHA. The caller must authorize that
scope, establish the current head, and independently verify the origin, tool
execution, tier, outcome, source and correlation to the finding. A report's own
finding ID is not proof of a match. Only reproduced matching results raise the
level: test evidence supports `test_reproduced` and an actual verified runtime
observation supports `runtime_verified`. Existing stronger levels are preserved.
The returned references include only matching reproduced observations. An empty
complete snapshot states in both card and summary that no CI evidence is
available; incomplete snapshots do not assert absence.

`assessPerfLensComparison` is an internal fixture adapter for a normalized pair
of synthetic measurements. Its separately trusted binding names the baseline
revision, metric, units, current review, head, finding, outcome, source, tool and
evidence reference. The adapter carries a `reproduced` outcome into
`assessPerfLensCi` only when both measurements are present and the binding agrees
with the exact baseline, metric, units, review, head and finding. A missing
measurement reports availability as unknown; mismatched metadata is
inconclusive. Values are not used to derive an outcome: this adapter defines no
threshold and converts no units. The existing assessor remains the ranking step.

This is a pure assessment helper, not an authenticated ingestion or publication
path. Engine and Action maintainers must implement trusted adapters for actual
reports, alerts and check runs, verify associations, enforce authorization and
current-head freshness, and connect the assessment to cards and summaries. The
upload admission's production freshness prerequisite remains in
[upload admission](upload-admission.md). The manifest does not declare Tier 2
PerfLens tools; accepting trusted Tier 2 records does not assert that tools ran at
that tier. Customer CI and maintainers must provide and verify live execution and
end-to-end behavior. No live systems were tested.
