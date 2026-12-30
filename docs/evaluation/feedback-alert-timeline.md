# Feedback acceptance drop timeline

`detectFeedbackAcceptanceDropTimeline(request)` in
`packages/evaluation/src/feedback-alert-timeline.ts` replays the existing
[`detectFeedbackAcceptanceDrops`](feedback-alerts.md) calculation across three
or more observation boundaries from one caller-authorized tenant snapshot.
The helper remains internal to the evaluation package and does not add a
dashboard route or notification path.

The caller supplies the tenant, findings, feedback signals, runs, explicit
`tolerance` and `minimumDecisions`, and RFC 3339 boundaries. Boundary input may
be unordered. The result sorts by precise instant, normalizes offsets to UTC,
and returns one interval for every consecutive pair. Fractional seconds are
preserved; two strings denoting the same instant, including different offset
spellings, are rejected.

Each interval delegates to the existing detector over the same snapshot. Thus
agent, preset, provider, model and revision grouping, tenant checks, feedback
timing and finding attribution retain their existing behavior. A missing,
incomplete or under-sampled group in an interval produces no candidate. The
timeline never compares non-adjacent observations, so a sparse middle point
cannot be bridged. Recovery is represented by an interval with no drop
candidate; a later drop can appear in a subsequent interval.

The helper accepts at most 100 boundaries and caps estimated replay work at
1,000,000 units, computed as twice the number of intervals multiplied by the
combined finding, signal and run counts. Exceeding either bound is rejected
before replay. Tolerance and minimum sample size remain caller-supplied; no
default quality threshold, production query, alert delivery or dashboard
integration is introduced.
