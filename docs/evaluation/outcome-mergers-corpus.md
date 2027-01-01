# JourneyWise outcome merger corpus v1

This local synthetic corpus replays versioned before and after snapshots of five
pull requests through `compareJourneyActionOutcomeConvergence`, the existing
internal entry point. Literal labels identify the pull request, flow, state,
action and exact outcome pair. Cases cover a success and validation error newly
sharing a destination, all three newly merged pairs from a three-outcome
collapse, pre-existing convergence, distinct destinations that remain separate,
and identically named actions in separate states.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/outcome-mergers-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Replay produced 5 true positives, 0 false positives and 0 misses: precision 1.00
and recall 1.00. The scorer includes the PR ID in each exact label; moving one
otherwise correct result to another PR yields 4 true positives, 1 false positive
and 1 miss, for precision and recall of 0.80. The fixture and replay follow the
local corpus pattern in [AccessFirst mapping baseline corpus](./access-first-baseline-corpus.md).

This measures exact attribution on five small synthetic PR snapshots already
normalized for the internal comparator. It does not evaluate source extraction,
real pull requests, the external evaluation corpus or production behavior. It
does not set or enforce a quality floor; the external corpus and any owner-set
floor or regression policy remain open.
