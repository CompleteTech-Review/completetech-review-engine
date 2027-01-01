# Branch output replay order

`dispatchWorkflowBranch` continues to start ready siblings up to the branch's
configured concurrency limit. Once dispatch and in-flight work settle, it
rebuilds the returned output map with keys in lexical order. This makes property
enumeration and `JSON.stringify` independent of sibling completion order while
preserving the map's null prototype and own properties whose values are
`undefined`.

The focused worker test controls three sibling completion schedules, verifies
that all three handlers can run concurrently, and compares output keys,
serialized output and replay readiness. It also cancels a two-sibling partial
run, then resumes its ledger and confirms the remaining sibling executes.

These are offline unit tests using injected handlers and graph replay. They do
not start Temporal or establish behavior in a live workflow service.
