# Retry replay across breaker window rollovers

`retry-window-rollover-replay.test.ts` replays a delayed, rate-limited stage retry
through successive caller supplied snapshots of confirmed provider failures. The
recorded failure occurs at logical time `100`; its `50` ms delay makes the attempt
eligible at `150`, and the explicit stage deadline is `500`.

The timeline first reaches the breaker threshold at the exact retry boundary, stays
open across repeated polls, and then rolls to a window below threshold. The replay
checks that the original eligible time remains `150`, that a close before the
deadline permits dispatch, and that a close at or after the deadline still returns
`exhausted`. A checkpoint advanced to attempt 2 returns `already_advanced` and
prevents a duplicate dispatch decision.

Failure identities follow the existing breaker validation: identical attempt and
sequence receipts count once, conflicting sequences for one attempt are rejected,
and failure rows or breaker snapshots from another provider revision fail scope
validation. The timeline uses logical time and explicit policy values only; window
membership is caller supplied. The replay adds no recovery default, persistence,
scheduler, or provider call.

Run the focused test with:

```bash
pnpm --filter @ctr/worker exec vitest run test/retry-window-rollover-replay.test.ts --maxWorkers=1
```
