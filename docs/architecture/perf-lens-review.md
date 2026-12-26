# PerfLens review contract

The manifest on main already lists algorithms, rendering cost, memory, CPU,
database access patterns and request latency, along with baseline review and
optional customer CI sources. The following offline review rubric and model
response contract are associated with `perf-lens-review-rubric@0.1.0`.

Review the changed code for input-dependent algorithmic growth, repeated or
unnecessary rendering, allocations and retention, CPU-intensive work, query
counts and data access patterns, and work on the request critical path. Identify
where and under what workload the cost arises, distinguish observations from
hypotheses, and propose a specific remedy. Avoid reporting speculative costs
without a concrete code location and explanation. Do not claim a measurement or
execution that was not provided.

| Actionable output           | Finding type                  | Maximum evidence level |
| --------------------------- | ----------------------------- | ---------------------- |
| Performance regression      | `performance-regression`      | `runtime_verified`     |
| Bottleneck analysis         | `bottleneck-analysis`         | `runtime_verified`     |
| Optimization recommendation | `optimization-recommendation` | `runtime_verified`     |

These ceilings are not evidence assignments. The model response validator accepts
only `model_inferred`, including when the context mentions CI. Independently
verified matching test or runtime evidence would be needed to raise the level;
that evidence ingestion and binding is outside this contract. No CI evidence is
fabricated when it is missing. The manifest's existing severity map is unchanged.

`buildPerfLensPrompt` places the authorized shared context bytes first and the
specialist instructions afterward, so a provider can cache the shared prefix.
The caller must obtain the artifact through the authorized run-bound context path;
the template does not authenticate its string, arrange provider caching, or run
a model. Context is untrusted data. The strict response schema rejects unknown
fields, including free-text verdicts, and does not produce a decision. Existing
policy computes decisions from validated findings and required work, independently
of model votes. This isolated contract is not connected to manifest reference
resolution or the specialist runtime; no live model, CI evidence, or end-to-end
performance review has been demonstrated. The original spec sections remain
unavailable, so this is a bounded engineering interpretation.
