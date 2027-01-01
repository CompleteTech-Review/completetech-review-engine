# Feedback precision series

`scoreFeedbackPrecisionSeries(findings, signals, runs, boundaries)` produces an
inclusive as-of snapshot for each group of agent, preset, provider, model and
model revision at each supplied RFC 3339 boundary. Boundaries are sorted by
instant and returned in canonical UTC form. Equivalent duplicate boundaries are
rejected. Each snapshot describes the **same supplied finding cohort**: the
caller must select findings appropriate to all requested observations; the API
has no publication timestamps and does not infer which findings existed then.

Run metadata is trusted caller input keyed by `reviewRunId`, not inferred from
feedback. Each run may appear once, must belong to a supplied finding, and carries
the preset. Each finding may carry trusted `modelProvenance` with its matching
`reviewRunId`, provider, model and pinned model revision. The caller must obtain
these identities from trusted provenance; this function validates the run match
but does not authenticate them. Missing dimensions become `null` and remain
distinct from known values; incomplete identities remain separate groups. Signal-to-finding and run attribution, redelivery identity,
user-only verdicts and reopen behavior use the existing feedback scorer. All
signals are validated, including those after the final boundary. Each finding
contributes at most one verdict to each observation, and undetermined findings
are retained; precision is null when there are no decisive verdicts. Redelivery
receipt times use the earliest receipt visible at the observation boundary.

Finding attribution and run identity are captured once before grouping, so
validation and grouping use the same values even if caller supplied getters or
later input processing mutates source metadata. Sparse findings, signals, runs
and boundaries are rejected with `FeedbackPrecisionError`.

Groups sort by agent, preset, provider, model and revision (null first), then
observations sort by time. Empty findings or boundaries produce no points.
The series accepts at most 100,000 findings, signals, runs or boundaries, and
at most 1,000,000 `(findings + signals) * boundaries` units of work.

This is an offline computation. The caller is responsible for obtaining trusted
run and finding dimensions and choosing the observation cohort and boundaries. Production
feedback ingestion, dashboard integration and alert thresholds remain follow-ups.
