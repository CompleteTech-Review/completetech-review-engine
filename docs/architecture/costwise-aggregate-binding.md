# CostWise head-bound aggregate input

`evaluateCostWiseAggregateBinding` adapts a complete snapshot of sanitized local
OpenCost or resource-profiler observations to the existing `evaluateCostWiseCi`
outcome contract. Every finding and observation carries installation ID,
repository ID and full reviewed head SHA, and each observation also carries an
explicit reviewed revision. Any mismatch is rejected. Duplicate finding or
observation IDs are rejected. A null or unknown finding association remains
contextual and cannot raise a finding's evidence level.

Each observation includes a caller-defined measurement scope, a positive
start/end period, a unit, a finite nonnegative value and an outcome from the
existing `confirmed`, `not-confirmed` or `inconclusive` contract. Measurements
for the same tool and measurement scope must use one period and unit. Distinct
scopes may use the same resource name without being merged. The numeric value
is preserved only as sanitized caller input to the binding boundary; this
adapter does not compare prices, make threshold decisions or infer a finding
from an increase. Only an independently supplied `confirmed` outcome for an
explicitly associated finding can raise evidence, following the existing
test/runtime mapping.

The strict input rejects extra fields, including account IDs and invoice
details. Callers must sanitize local exports, authenticate installation and
repository identity, establish the reviewed SHA and snapshot completeness,
validate measurement scope, period and unit semantics, and independently
establish the finding association and confirmation outcome. The function does
not authenticate attestations, read billing systems, fetch prices, or prove
that caller claims are true. It supports offline evaluation only; live intake
and review-card integration remain separate work.
