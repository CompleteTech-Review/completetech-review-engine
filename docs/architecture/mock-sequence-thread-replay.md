# Mock stage sequence thread replay

`apps/worker/test/mock-sequence-thread-replay.test.ts` exercises the worker's
`executeMockStageSequence` through the real `@ctr/review` stage functions. Each
stage owns its normal bounded Node worker thread; the test does not replace stage
functions or assert on elapsed time. The outer Vitest timeout is generous so the
check concerns the sequence contract rather than machine speed.

The synthetic clean fixture contains a TypeScript file and its adjacent empty test
file. The blocking fixture contains an `eval` call and a required failed test tool
under `fail_closed_for_mandatory`. Both carry a fixed synthetic tenant, repository,
pull request number and head SHA. The clean and blocking observed runs assert the
final stage's completed status and head binding, the dry-run publication identity
with no writes, and one-to-one equality between finding observations and the final
review findings. Each observation has timestamped evidence with its producer
source. The blocking fixture also asserts the blocking decision in the stage and
publication summary.

The replay establishes that the sequential observed M1 path can run both stages
with actual bounded workers and return the observed stage's publication and
attribution contract. A separate unobserved replay establishes that the default
path returns the fixed stage without observation evidence. Malformed input and an
already-aborted signal both produce incomplete, non-publishing results. This is a
local synthetic test of sequential execution only; it does not exercise Temporal,
database orchestration, live providers or GitHub publication.
