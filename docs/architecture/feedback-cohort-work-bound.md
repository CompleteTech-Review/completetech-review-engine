# Feedback cohort inventory work

Historical feedback precision cohorts validate the complete caller input before
applying publication cutoffs. This keeps malformed findings, signals, run
metadata, publication records and boundaries visible even when a record would
not yet appear in a requested cohort.

Run and finding publication observations are indexed once. Signal inputs are
also indexed by finding after complete validation, and run metadata is indexed
by run. Each boundary scans the findings to select those whose run and finding
publication instants are both at or before that boundary. It gathers signals
from the selected finding buckets and supplies metadata for only the selected
runs to the existing series scorer.

For `F` findings, `S` signals, `R` run metadata records, `P` publication
records, and `B` boundaries, inventory validation and index construction take
linear `O(F + S + R + P)` work. Boundary cohort selection adds `O(B × F)` and
visiting eligible signal and run buckets adds work proportional to those
eligible entries. This avoids the former `O(B × (R + run publications))`
inventory scans. The existing input size and finding/signal-by-boundary limits
remain unchanged, as does scoring policy.

The work bound is tested with deterministic metadata property-read counts,
including a large inventory with few early eligible findings. Small shuffled
histories are also compared with independently filtered calls to
`scoreFeedbackPrecisionSeries`.
