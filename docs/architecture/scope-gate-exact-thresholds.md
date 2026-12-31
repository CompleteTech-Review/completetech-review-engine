# Scoping release gate exact thresholds

`compareScopingReleases` keeps its displayed aggregate scores and signed
candidate-minus-baseline changes. For the decision, it calculates each adverse delta
from integer counts before division: baseline minus candidate for contradictions caught
and requirement coverage, and candidate minus baseline for round totals. The rates use
the shared expected-count denominator; rounds use the corpus case count. The resulting
number is compared directly with the supplied tolerance. Equality is within tolerance,
and any greater adverse value is a regression, including a difference just above an
exactly representable boundary.

Round counts are individually validated safe integers. Their aggregate is accumulated
with a safe-integer check in the scorer and comparison, and an overflow rejects the
replay instead of producing a rounded mean or gate input. Incomplete scores remain
incomparable, and overall precedence remains regression, then incomparable, then
within-tolerance.

Fictional replay tests cover all three metrics, exact and adjacent tolerance values,
scientific notation, large safe round totals, overflow and incomplete replays. They
verify arithmetic and gate behavior only; they do not establish corpus label truth or
select release policy thresholds.
