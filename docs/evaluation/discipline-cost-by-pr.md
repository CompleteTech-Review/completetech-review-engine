# Actual cost per PR by discipline

`disciplineCostByPr` in `packages/evaluation/src/discipline-cost-by-pr.ts` is a
private offline evaluation report. It combines independently trusted discipline
assignments with completed recorded receipts, case-to-PR mappings, and actual
cost observations. It performs no storage, provider, network, or public export
operation.

The report groups rows by corpus identity and the complete versioned agent,
preset, and model identity, then reports each assigned discipline separately.
It reuses `disciplineReceipts` and `baselineCostEvidenceReport` for receipt,
mapping, and observation validation, and uses the core cost-per-PR calculator
for each discipline's mapped observations. Multiple review runs for one
repository and PR contribute to total spend and run count while that PR counts
once in the per-PR average. Repository is part of PR identity, so equal PR
numbers in different repositories remain distinct.

Rows can overlap: if a repository PR has reviewed cases assigned to multiple
disciplines, its spend appears in each applicable discipline row. The rows are
views by discipline and must not be summed as independent spend.

Coverage reports completed, mapped, and observed case counts. Cost is measured
only when all completed cases for that discipline and versioned group have a
mapping and an observation. Missing coverage yields `costPerPr: null` and
`not_measured`; a fully observed zero remains a measured zero. Incomplete runs
are listed separately and do not enter measured totals. Costs use ledger micros
and depend on caller-trusted `actualMicros`; reserved or committed amounts do
not substitute for actual spend.

The helper accepts records already isolated to one trusted tenant and validates
consistency rather than authenticating assignment, receipt, or billing sources.
Tests use synthetic records. It does not establish live billing or a production
baseline.
