# Synchronize burst order replay

`apps/worker/test/synchronize-burst-order-replay.test.ts` replays short, explicit
event traces through `observeSynchronize` and `releaseSynchronize`. Its small
independent oracle stores the greatest accepted order, current head, quiet
deadline, and whether that PR has emitted. It compares production state and each
run emitted after every event. Assertion messages include the trace prefix, so a
failure gives the exact observation and timer sequence to reproduce.

The traces cover A → B → A head changes, repeated delivery with no deadline
extension, equal-order conflicting heads, an old timer arriving after newer
observations, duplicate timer delivery, separate PRs with identical heads and
deadlines, the 90,000 ms default, and a zero-length quiet period. For an
observation and timer due at the same timestamp, separate traces exercise timer
first and observation first. The first ordering may release the old head before
the newer observation is processed; in the second, the old timer is stale and
cannot release it. A later order is still accepted after a release.

This is deterministic decision-function coverage with no real clock, storage,
timer scheduler, cancellation, or restart machinery. It establishes behavior
only for the supplied bounded traces and does not establish durable coordination
or end-to-end review execution.
