# Tool-pack report byte snapshot

`runToolPackReport` treats the report returned by the trusted executor as an
untrusted byte view at the boundary to evidence ingestion. It reads the report
property once, copies the view's actual byte range into runner-owned storage,
and checks that copied byte length against the selected format's limit. The
same copy is passed to ingestion, so validation and normalization observe the
same bytes even when the executor returns a changing accessor or a view with a
custom iterator.

The snapshot preserves typed-array view bounds, including `Buffer` subviews
with a nonzero offset. Empty or oversized snapshots fail as `invalid_report`
before ingestion. Execution failures and cancellation keep their existing
error categories, and a trusted executor `repositoryRoot` continues to flow
through the normalizer options independently of the report contents.

This contract defines the runner's report handoff. It does not change cache
accounting or implement the executor sandbox.
