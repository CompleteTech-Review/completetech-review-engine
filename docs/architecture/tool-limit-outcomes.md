# Tool pack resource limit outcomes

`createLimitedToolPackExecutor` adapts a trusted isolation runner to the existing
`ToolPackPorts.execute` contract. Callers provide explicit CPU, memory, filesystem,
and elapsed time budgets. The adapter accepts report bytes only when the runner
positively confirms completion, reports no limit violations, and returns a nonempty
report within the invocation's byte limit. Violations, incomplete termination,
cancellation, runner errors, and malformed reports produce a bounded failure reason
separate from report bytes. Failed output cannot reach ingestion or the cached
executor's store.

This is reporting and fail-closed adaptation only. Real CPU, memory, filesystem,
and elapsed time enforcement by a production isolation layer remains outstanding.
This change does not select an isolation platform or production budgets. The owner
must approve budgets and the isolation integration must provide enforcement evidence
before those claims can be made.
