# Context transform dispatch observations

This focused offline test exercises two `context_transform` nodes through
`dispatchWorkflowNodeWithObservation`, using the real
`transformWorkflowContext` implementation from `@ctr/review`. The first node
redacts a bounded source under an explicit tenant, run and head binding. The
second node truncates its predecessor at a UTF-16 boundary inside a multibyte
character. The assertions show that dispatch supplies only each node's declared
direct predecessor, transform metadata retains the run binding and identifies
the node and predecessor, and observations contain no source or transformed text.

The test also runs a redactor that throws with private input in its error. Dispatch
returns a sanitized failed result and metadata-only observation; graph replay
prevents the truncate successor. A resumed run starts with the redact completion
record and saved output, then executes truncate. Its final transformed output
matches uninterrupted execution. Counting the saved redact observation together
with the resumed truncate observation yields the same two node observations as
uninterrupted execution; a completed node itself is not observed again.

This proves the offline dispatch and observation wrapper pass the transform node,
its isolated direct dependency, and execution outcome through the expected boundary.
The transform remains an injected callback in dispatch: the test composes it
directly and adds no worker export, telemetry, persistence, authorization, or live
workflow integration. Callers still own source authorization, provenance checks,
run pinning, durable records and output storage.
