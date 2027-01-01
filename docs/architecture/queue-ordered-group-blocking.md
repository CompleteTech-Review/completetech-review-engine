# Offline ordered queue group blocking

`reviewQueueOrderedGroupBlocking` models a caller-supplied bounded FIFO snapshot for independent groups. Each group supplies whether ordering is known, a retention duration, and the first message's remaining delay. Each normalized sequence item supplies an ID, current age, and declared service duration; age and duration may be explicitly unknown. Milliseconds are non-negative safe integers, and the model accepts at most 50 groups, 100 messages per group and 500 messages total.

For a known FIFO order and head delay, each message's earliest start is the head delay plus the service durations of preceding messages. A message is an expiry risk only when that delay is strictly greater than its current remaining lifetime; equality is considered serviceable. The aggregate drain comparison uses the first message's remaining lifetime, while per-message comparisons use each message's own age. This makes later-message expiry visible even when total modeled drain fits the head's lifetime. Exact accumulated times are returned as decimal strings.

Unknown ordering makes the group's starts inconclusive. Unknown head delay prevents all start projections, and an unknown service duration prevents projections for subsequent messages. Unknown age preserves a known start but leaves that message's expiry inconclusive. Empty groups need no timing inputs. The inputs are bounded offline assumptions, not broker observations, policy defaults, delivery guarantees or evidence of actual expiry; results are capped at `model_inferred`.

Focused behavior is covered by `packages/evidence/test/queue-ordered-group-blocking.test.ts`.
