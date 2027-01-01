# CostWise OpenCost allocation window correlation

`evaluateCostWiseAllocationWindows` is an internal offline helper for caller-normalized
OpenCost observations and independently verified CostWise comparisons. The caller binds
each comparison to the current installation, repository and head SHA and attests its
outcome before calling the helper.

An observation substantiates a comparison only when cluster, namespace, workload, both
window bounds and cost unit match. Bounds are compared as instants and each interval must
have a start before its end. Partial overlap, a different namespace, or a similarly named
workload does not match. Observation IDs are passed through as distinct evidence IDs;
duplicates are rejected. The helper delegates the resulting evidence and caller-attested
outcomes to `evaluateCostWiseCi`, which applies the existing confirmation and evidence-level
rules. It does not calculate amounts, set thresholds, or include raw billing quantities in
diagnostics. A complete empty snapshot retains the existing no-CI-evidence message.

This helper does not authenticate sources, fetch OpenCost data, prove snapshot completeness,
verify comparison outcomes, or connect evidence to published review cards. Those checks
remain with the caller and future integration work.
