# Scoping completion cohort comparison

`reportScopingCompletionCohort` adds case completion membership and paired round counts to the existing `compareScopingReleases` report. It invokes both `scoreScopingReplay` and `compareScopingReleases` on the same corpus and release replays, so the existing aggregate scores, denominators, changes and tolerance result retain their established meaning.

The report partitions every corpus case into four cohorts:

- `measuredOnBoth` includes baseline and candidate round counts and the signed candidate-minus-baseline difference.
- `newlyMeasured` includes the baseline reason for having no round measurement and the candidate round count.
- `noLongerMeasured` includes the baseline round count and the candidate reason for having no measurement.
- `unmeasuredOnBoth` includes each release's reason.

A missing replay case is `missing-replay-case`. A replay case with `completed: false` is `explicitly-incomplete`. A present, completed replay whose requirement or contradiction outcomes are incomplete is `incomplete-replay-outcome`. The scorer still validates case identifiers, exact answer references, values and fixture version before producing the report. Cohort entries follow corpus case order; changes to replay case order do not change the report.

Paired differences expose changes for cases measured in both releases, so a high-round interview dropping out cannot be read as an improvement from the remaining cases' average. The existing release-level rounds aggregate remains alongside the cohorts and follows the scorer's rules: it is null when any corpus case is incomplete or missing. An empty paired cohort is valid and has an empty `measuredOnBoth` list.

## Evidence and limits

The test suite uses the fictional local `scoping-v1` corpus and synthetic replay outcomes. Round values and completion labels are assessor-supplied; this report does not run interviews or establish that labels are true. It reports a comparison and preserves the existing tolerance result, but does not publish a release verdict or activate a regression gate. Results apply only to the supplied validated corpus and replay inputs; they do not establish behavior on recorded participant interviews or other corpora.
