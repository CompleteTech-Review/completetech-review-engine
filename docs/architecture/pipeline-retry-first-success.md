# Pipeline retry first success

`assessPipelineRetryFirstSuccess` combines the offline run history projection with its attempt coverage projection. It reports the earliest observed successful attempt per workflow and run, alongside the latest attempt and conclusion.

A success is proven to be first when there is no missing attempt ordinal before it. A missing earlier ordinal makes the earliest observed success uncertain because that attempt could have succeeded. Missing attempts after a known success do not change its first-success result. A completed run with contiguous history and no successful attempt is `no_success`; missing history makes that result `uncertain`; a run whose latest attempt is pending is labeled `pending`. The observed success and latest pending or failed state remain independently visible.

Missing attempts are represented as compact inclusive intervals, so large attempt ordinals do not require iteration across every ordinal. The input projections must have matching repository/head scope and the same workflows and runs.

This is static evidence from caller-supplied normalized Actions history. It does not fetch GitHub data, execute workflows, inspect logs, or prove what an omitted attempt did. Truncated history prevents a negative no-success conclusion. The fixture measures local precision and recall against independent synthetic labels and counts uncertainty separately; external evaluation floors remain open for the evaluation owner.
