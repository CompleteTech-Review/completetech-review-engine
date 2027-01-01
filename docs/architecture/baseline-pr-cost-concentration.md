# Baseline PR cost concentration

`baselinePrCostConcentration` projects the existing validated baseline cost evidence
into per-group counts and actual micros for PRs with one observed review and PRs with
multiple observed reviews. It uses the existing `(corpus digest, agent, preset,
model)` group identity and the cost report's case-insensitive `(repository, PR
number)` identity. A replayed evaluation receipt contributes once, while each
distinct validated review run contributes one review and its actual micros.

Each measured group reconciles its PR count, review count and actual micros to the
existing `costPerPr` summary. Incomplete groups have no concentration breakdown.
This offline projection does not infer run order, charge customers or publish a
baseline. Its inputs remain caller-trusted evidence; the output is not a live or
published M1 baseline.
