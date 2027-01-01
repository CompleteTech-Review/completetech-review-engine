# Pipeline attempt gap delta

`comparePipelineAttemptGapDelta` compares two projections made with
`projectPipelineRunHistory` for the exact same repository and head, then assesses
each with `assessPipelineAttemptCoverage`. Both reads must use the same workflow
inventory. It reports per workflow and run which missing attempt intervals were
filled and which attempts became missing within the shared observed horizon.

The shared horizon ends at the smaller highest observed attempt ordinal for a
run present in both reads. Interval subtraction works on ranges, so even a gap
spanning a very large ordinal range is never expanded into individual attempts.
Equal missing counts at different ordinals therefore remain distinguishable.
Missing intervals beyond the shared horizon are reported separately as each
read's tail; this keeps ordinary history growth from looking like an interior
gap change.

Runs present on only one side are labeled `new` or `disappeared`. Their missing
intervals are retained as side-specific evidence and are not called filled or
newly missing. Workflow records that are absent in both reads produce no run
entry. Pending state and each projection's truncation and aggregate status stay
visible in the result. A record absent from a read does not establish that an
attempt recovered, and incomplete or truncated history cannot supply a missing
outcome.

This report describes history coverage only. A filled gap means the later read
contains that attempt ordinal; it does not mean the attempt passed or that the
run recovered. Run conclusions remain those recorded by the projector and are
not interpreted or changed by this comparison. The module is internal, performs
no I/O, and does not change package exports or live integrations.
