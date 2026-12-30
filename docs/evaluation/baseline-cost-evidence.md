# Baseline cost evidence

`baselineCostEvidenceReport` in `packages/evaluation/src/baseline-cost-evidence.ts`
adds caller-supplied cost evidence to the grouped offline evaluation report. Supply
completed evaluation receipts with independently trusted configurations, a
run-and-case-to-PR mapping, and cost observations explicitly associated with those
same completed runs and cases. All three inputs must already be isolated to the same
tenant by the caller. The function does not access storage, a provider, or a network.

Each mapping must identify a case retained by a completed receipt. Its preset must
exactly match that run's trusted configuration. Each observed case must have exactly
one cost observation with a unique review-run identity. Duplicate mappings,
duplicate observations, unknown cases, failed-run associations, and preset mismatches
are rejected. Multiple evaluation runs or cases may map to the same repository and
PR; the core calculator then counts that PR once for its per-PR average while adding
all observed runs to the spend total.

The report preserves the precision groups and adds `costCoverage` counts for
completed, mapped, and observed cases. Cost is `measured` only when every completed
case in that group has both an independent mapping and an observation. Otherwise
`costPerPr` is null and its status is `not_measured`; partial observations are not
presented as a complete baseline. A genuine observed zero is reported as zero.
`actualMicros` must come from a caller-trusted usage or billing observation. Reserved
or committed amounts, tokens, and elapsed time never fill in missing actual spend.

The cost summary uses the existing core calculator's per-preset output, in ledger
micros: run count, unique PR count, totals, average, median, and p95. The calculator
receives the preset name after the adapter has checked it against each exact
evaluation configuration. This function does not publish a baseline, establish live
spend, choose a currency, or set quality thresholds. Maintainers still need to
provide and review suitable same-tenant production evidence before making those
decisions.
