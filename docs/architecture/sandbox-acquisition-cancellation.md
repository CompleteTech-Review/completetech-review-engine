# Sandbox acquisition cancellation

`createOfflineToolPackExecutor` checks the caller's signal before requesting a
sandbox session and passes the signal to the injected backend. While acquisition
is pending, cancellation ends the executor's wait immediately. If acquisition
later returns a session, the executor owns and disposes that session once; it
never calls `run` on it. A late acquisition rejection is observed. A cleanup
failure for a late session is consumed because cancellation has already ended
the invocation, while an ordinary disposal failure remains an execution failure
and prevents ingestion.

The acquired session is still checked for a supported isolation type and exact
snapshot ID and content hash before execution. Budget validation and the narrow
request shape are unchanged. The runner tests use an injected backend and
deterministic deferred promises, including a cancelled acquisition alongside a
normal sibling execution. They do not provision a real sandbox or establish
that a backend honors cancellation internally.
