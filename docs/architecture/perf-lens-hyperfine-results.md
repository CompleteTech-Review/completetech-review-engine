# PerfLens hyperfine results

`assessPerfLensHyperfineResults` is an offline adapter for sanitized hyperfine
JSON. A caller supplies baseline and current run IDs, their revisions, and
case IDs associated with each hyperfine result. The associations must come
from trusted run and case records; identifiers copied from a benchmark report
alone do not establish provenance. Cases are paired by case ID, so result order
does not affect pairing. The adapter validates the trusted run IDs, baseline
revision, current head, review and finding against the caller's binding.

For each paired case, the adapter reads hyperfine's documented `median` duration
in seconds. It requires finite result fields, equal sample counts and exit code
counts, and zero exit codes for every sample on both revisions. Missing runs,
duplicate or unmatched case IDs, failed samples, stale heads, or conflicting
metric and unit bindings yield inconclusive evidence. The adapter never returns
the `command` strings.

The trusted binding supplies the verdict. The adapter does not compare timing
values to a threshold or derive a regression. A reproduced hyperfine result is
test evidence; benchmark metadata cannot promote it to `runtime_verified`.
`assessPerfLensComparison` remains the existing ranking path and preserves the
finding's stronger evidence level. Incomplete input remains distinguishable
from an assessed result.

This adapter does not execute commands, authenticate CI, prove run or case
associations, or publish results. The engine and Action maintainers must supply
those trusted associations, enforce authorization and current-head freshness,
and connect the assessment to review cards and summaries. No live CI or
hyperfine execution was tested.
