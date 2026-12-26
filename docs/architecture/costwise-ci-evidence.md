# CostWise CI evidence evaluation

The CostWise manifest already declares OpenCost, read-only cloud billing and
resource profiler evidence. `evaluateCostWiseCi` evaluates a complete normalized
snapshot for one installation, repository and full head SHA. Each record names
its tool, tier (1 or 2), origin (companion Action, alert or check run), source
(test or runtime), outcome and an explicitly attested finding ID or null. A
confirmed matching test or runtime record can raise the respective finding to
`test_reproduced` or `runtime_verified`; negative, inconclusive and unmatched
records cannot. Existing levels are preserved. Cards and the summary distinguish
no CI evidence from evidence that does not match a finding.

The evaluator checks shape, duplicate IDs and exact scope, but it does not fetch,
authenticate or normalize evidence, establish that a snapshot is complete, or
verify an outcome or finding match. The caller must establish all of these from
trusted sources before invoking it. A matching tool or location alone does not
prove a finding. Never pass untrusted claims as verified results. This pure
offline function does not connect to billing APIs or modify customer resources.

Integration still requires the upload binding dependency, authorized ingestion
and normalization of Action artifacts, alerts and check runs, trusted matching,
and connecting these outputs to actual review cards and summaries. The repository
owner and integration maintainers must arrange access and verify live behavior.
