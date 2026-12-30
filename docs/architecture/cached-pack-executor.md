# Cached tool pack executor

`createCachedToolPackExecutor` is an internal opt-in adapter between a trusted
tool pack executor and `runToolPackReport`. Its caller supplies a `ToolResultStore`,
a trusted digest resolver, and the underlying executor. The resolver receives the
exact immutable `ToolPackExecution` prepared by the runner and returns the digest
of the effective trusted configuration and the admitted snapshot blob. The key
also includes tenant, tool ID, and exact tool version.

Cache hits return copied report bytes through the ordinary runner path, so every
invocation gets its own binding, expiry, receipt, normalization, and ingestion.
The runner applies that invocation's report byte limit to hits as well as misses.
The adapter checks cancellation around digest resolution and lookup, passes the
signal to execution, and does not retain a cancelled, failed, empty, or oversized
result. Concurrent misses remain independent.

Only successful reports without `repositoryRoot` are retained. A root is an
invocation-specific execution dependency and is not part of the cached bytes; a
root-dependent result therefore bypasses insertion. The adapter does not select
production capacity, enable a runner, or reuse artifact receipts. The caller must
still establish trusted digest authority and that output is deterministic for
the keyed inputs. No sandbox or live executor behavior is claimed.
