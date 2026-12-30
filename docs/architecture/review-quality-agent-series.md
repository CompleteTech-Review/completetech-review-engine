# Review quality per-agent series preview

The read-only quality preview includes a per-agent precision section using local fictional examples with the shape of `FeedbackPrecisionSeriesPoint` from the evaluation scorer. It groups observations independently by agent, preset, provider, model, and model revision, and orders each group's observations by `asOf`.

Accepted and rejected counts are shown separately from undetermined findings. Precision is unavailable when the scorer's precision is `null`, which means there are no accepted or rejected decisions for that point. Missing attribution remains visible as `Unavailable` for each affected dimension rather than being merged into another dimension.

The section makes no API calls and does not read customer data. It does not change the existing trend or fictional report sections, introduce quality thresholds, or represent a production dashboard integration. Trusted runtime capture and dashboard readback remain future work for their owners.
