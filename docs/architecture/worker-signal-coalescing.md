# Worker shutdown signal coalescing

The worker installs one handler for `SIGINT` and `SIGTERM`. A signal is remembered
even before the worker is ready, and the existing initialized worker guard prevents
calling `shutdown()` before its state is `RUNNING`.

Once a running worker accepts a shutdown handoff, the handler records that handoff.
Further signals do not call `shutdown()` again while Temporal's reported state
still lags behind the request. The lifecycle waits for the worker run promise to
settle before removing both listeners and shutting down runtime telemetry. A failed
telemetry flush keeps its fixed warning and cannot replace a worker execution error.

The injected emitter tests cover both `SIGINT`/`SIGTERM` orders, one worker stop,
listener cleanup, telemetry shutdown after worker settlement, and failure isolation.
They do not exercise operating-system signal delivery or a live Temporal worker.
