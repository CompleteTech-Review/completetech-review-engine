# Baseline cost components

`baselineCostComponentsReport` builds on `baselineCostEvidenceReport`, so completed
receipt checks, trusted case mappings, observation validation, duplicate review run
rejection, and actual cost calculation retain the established behavior. It groups
observed cases by mapped repository and pull request inside each versioned evaluation
group.

Actual amounts are reconciled with the core cost-per-PR calculator. Committed and
reserved amounts are reported as independent totals. Their coverage counts only cases
where that optional field was supplied: an explicit zero is an observation, while an
omitted value contributes neither an amount nor coverage. Partial totals remain
visible with `complete: false`; they are never presented as complete component costs
or added together into a price. Component sums use checked safe-integer arithmetic.

The report consumes offline evidence and caller-trusted mappings. It does not access
the companion repository, pricing, billing, or payment systems.
