# Review latency repository identity

`reviewLatencyByPullRequest` groups a repository and pull-request number within
each pinned corpus and agent, preset, and model configuration. Repository
identity is case-insensitive: accepted repository names are lowercased before
grouping and in the returned PR latency rows. Input validation remains strict;
repository names must be nonempty and have no leading or trailing whitespace.

Mappings with different casing therefore share one bucket across runs and heads.
Each verified publication still pairs with its own matching admission, so the
earliest publication keeps that admission's start time and head. Pending, failed,
late, and missing-admission counts accumulate in the shared bucket. Equal PR
numbers remain separate when repository identity or pinned configuration differs.

This aggregation affects only the PR latency breakdown. Case-level first-review
metrics and their run denominators continue to come from
`firstReviewPresetEvidence` unchanged.
