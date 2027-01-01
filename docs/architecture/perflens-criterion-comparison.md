# PerfLens Criterion comparison

`assessPerfLensCriterionComparison` is an offline adapter for bounded normalized
Criterion.rs observation fixtures. It pairs completed baseline and current
observations only when group, function, input identity, statistic and unit all
match. Input identity is explicit so repeated function names with different
parameters cannot be conflated. Failed attempts, missing observations and
nonmatching metadata do not form a comparable pair.

The adapter never computes a regression from point estimates. A separately
trusted binding must match the tenant, installation, repository, review, head,
finding, baseline revision and every Criterion identity field. Only the
caller supplied `regression` outcome on that matched pair raises the finding to
`test_reproduced`; caller supplied noise and no-regression outcomes remain
unpromoted. This preserves the existing evidence policy.

The helper does not authenticate or authorize a caller, establish freshness,
ingest reports, run benchmarks, or publish cards. The caller must establish
those properties and independently verify the outcome. Empty complete evidence
states that no CI evidence is available in both card and summary; incomplete
empty evidence says availability is unknown. These fixtures do not establish
live Criterion producer compatibility or end-to-end review behavior.
