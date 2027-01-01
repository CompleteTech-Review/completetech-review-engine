# Tool-pack executor and ingest callback continuity

`runToolPackReport` captures both `ports.execute` and `ports.ingest` before
starting execution and invokes both with `ports` as their receiver (`this`).

Reading `ports.ingest` only after awaiting execution allowed a concurrent swap
of `ports.ingest` to route an active invocation's receipt, report bytes and
provenance into a different sink. Capturing both methods after input validation
and cancellation checks keeps each invocation attached to the callbacks selected
for it while preserving all existing checks for invalid declarations, byte
bounds, execution failures and cancellation.

Subsequent invocations read the current `ports.execute` and `ports.ingest`, so
newly configured callbacks take effect on the next run. Capturing the method
references preserves the `ports` receiver, not a deep snapshot of mutable
state stored on `ports`.

The public interface, sandbox permissions and tool-pack declarations are
unchanged. The [regression tests](../../packages/evidence/test/pack-executor-ingest-continuity.test.ts)
use local fakes with controlled executor promises to verify concurrent SARIF and
changed-line JUnit invocations, failed execution and cancellation before
ingestion.
