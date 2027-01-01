# Check conclusion delivery coverage

The workflow state mapping is exercised through `composeConsolidatedReview` and the
aggregate Check Run lifecycle using synthetic review results and an in-memory writer.
The delivery test covers approved, approved with notes, changes requested, disputed,
human review, incomplete under fail-closed and fail-open, and failed runs. Expectations
for the mapped conclusion are listed independently in the test scenarios.

Each scenario checks the exact completed conclusion for a fresh lifecycle and a resumed
in-progress lifecycle. Both paths retain the expected head SHA, `run:<runId>` external
ID, and dashboard details URL across their writes. A writer response with a different
valid conclusion after accepting completion leaves the lifecycle in `update_uncertain`,
and a second completion attempt is rejected without another terminal write.

`neutral` is accepted by the Check Run conclusion schema and lifecycle, but no workflow
state maps to it. The state-to-conclusion delivery matrix therefore covers every
conclusion currently emitted by the workflow mapping rather than fabricating a state
that production mapping does not support. This test does not exercise annotation
batching, live GitHub, or approval policy.
