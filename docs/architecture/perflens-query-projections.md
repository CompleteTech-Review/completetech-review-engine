# PerfLens query projection delta

`comparePerfLensQueryProjections` compares complete caller-normalized observations
for stable query sites. A site reuses the function identity, site identity and
source location conventions of the loop data access comparison, and adds a stable
data source identity plus an explicit projection mode: `unknown`, `all`, or
`fields` with a list of selected field names.

The comparator considers sites that remain repeated in both revisions and have
the same data source identity. A move from a known field set to a strict superset
reports `projection-widened`; a move from a known field set to `all` reports
`projection-became-unbounded`. Field lists are set-like, so duplicates and order
do not create findings. Narrower sets, unchanged sets, missing sites and sites
that are not repeated in both revisions produce no finding.

Incomplete observations, an unknown multiplicity or projection at a matched
site, and a changed data source identity make the result inconclusive. Malformed
records, duplicate function/site identities, contradictory names for a function
identity and oversized inventories are rejected. Every result is
`model_inferred`: callers provide the observations and identities; this helper
does not parse SQL, execute queries, run benchmarks or estimate costs.
