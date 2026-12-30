# Pipeline attempt transitions

`projectPipelineAttemptTransitions` derives a bounded internal view from the
normalized attempt records accepted by `projectPipelineRunHistory`. It delegates
scope validation, workflow/run identity checks, duplicate conflict handling,
deduplication, and the 500 record limit to that projector.

Attempts are ordered by their numeric attempt number. A run is `recovered` only
when a completed attempt with conclusion `failure` is followed by a later
completed attempt with conclusion `success` in the same run, workflow, repository,
and head. A latest unfinished attempt after a failure is `pending`; a completed
latest attempt that did not succeed is `not_recovered`. Runs without a recorded
failure are `not_applicable`. A skipped attempt does not count as a failure, and
a success from another run or workflow cannot establish recovery.

The latest attempt and its status are always preserved. A missing attempt number,
including history that starts after attempt 1, marks that run partial. The
projection's overall `partial` flag is also true when the underlying history is
incomplete or truncated. Partial history may show a recovery among observed
attempts, but does not claim that unobserved attempts are absent.

This is an offline internal projection. It does not paginate, read live Actions
data, promote evidence, or make readiness decisions.
