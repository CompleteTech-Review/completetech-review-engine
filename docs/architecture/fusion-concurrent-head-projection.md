# Concurrent fusion turn projection evidence

[`fusion-concurrent-head-projection.test.ts`](../../packages/review/test/fusion-concurrent-head-projection.test.ts)
exercises two concurrent [`runFusionTurnProjection`](../../packages/review/src/fusion-turn-projection.ts)
calls with synthetic specialist manifests, overlapping rosters (`test-pilot` in
both runs), distinct rubric versions, distinct 40-character reviewed head SHAs,
distinct shared contexts, and independently controlled deferred fake turns.

## Scenarios covered

- **Interleaved completion (second call settles first):** Both turns start before
  either resolves. Each captured request is asserted to contain only its own
  `sharedContext`, ordered `sections`, `rubricRef` versions, rubric text, and
  per-agent instructions. Run B resolves before Run A. Both outputs preserve
  their validated section order, keep overlapping `test-pilot` findings tied to
  each run's own head SHA and evidence count, and match isolated control runs.
- **Stale response accidentally delivered to the other run:** When Run B's full
  response payload is mistakenly returned to Run A, Run A rejects without
  retrying and Run B's result matches its isolated control. A second case keeps
  Run A's member IDs intact while returning an overlapping `test-pilot` finding
  with Run B's head SHA; Run A rejects with `Finding head does not match` without
  retrying.
- **Failed member alongside a missing member:** Run A returns one succeeding
  member with a finding, one explicitly `failed` member, and omits the third
  member (`missing`). Section order, statuses, findings, and evidence counts
  match the isolated control while concurrent Run B completes cleanly.
- **One call cancelled while its sibling completes:** Aborting Run A's
  `AbortController` while both turns are in flight causes Run A to reject with
  its abort reason when its late response resolves, without retrying. Run B's
  signal remains unaborted and its output matches its isolated control.

## Limits and exclusions

All inputs, manifests, rubrics, and responses are synthetic and offline. This
note adds no changes to fusion allocation, external model calls, durable worker
execution, persistence, or dashboard code. It does not establish live model
attribution quality, approved low-risk rubric groups, or reservation ceilings,
which remain owner decisions under #594 and #595.
