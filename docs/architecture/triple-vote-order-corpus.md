# Triple consensus vote completion order corpus

`packages/model-registry/test/triple-vote-order-corpus.test.ts` checks that the
pinned triple consensus smoke workflow
(`docs/examples/workflow-triple-consensus-v1.json`) produces the same consensus
verdict and finish eligibility regardless of the order in which the three
independent vote branches settle.

The test drives `runTripleConsensusSmoke` directly with deferred local callbacks
and fixed trusted `IndependentVoteSelection` values for `deep`, `verifier`, and
`third`. Before settling any deferred promise, it asserts that all three branch
callbacks have started.

For each scenario, it enumerates all six completion permutations of
`['deep', 'verifier', 'third']`:

- **Agreement**: all three branches return `agree`. Expects `accepted`, counts
  `{ agree: 3, disagree: 0, abstain: 0, total: 3 }`, and `finish` completed.
- **One dissent**: rotated across `deep`, `verifier`, and `third` so a
  positional mixup would change attribution. Expects `unresolved`, counts
  `{ agree: 2, disagree: 1, abstain: 0, total: 3 }`, `consensus` failed, and
  `finish` prevented.
- **Abstention**: rotated across `deep`, `verifier`, and `third`. Expects
  `unresolved`, counts `{ agree: 2, disagree: 0, abstain: 1, total: 3 }`,
  `consensus` failed, and `finish` prevented.
- **Failed branch**: rotated across `deep`, `verifier`, and `third` with a
  rejected promise. Expects `consensus: null`, the failed branch recorded as
  `failed`, and both `consensus` and `finish` prevented.

Each run checks four concerns separately:

1. The ledger completion trace in actual settlement order (all six traces per
   case are distinct).
2. Predecessor attribution (`consensus.votes` ordered by codepoint: `deep`,
   `third`, `verifier`, with each branch's own `agentId` and `vote`).
3. Vote counts (`consensus.counts`) and `missingPredecessors`.
4. Finish eligibility (`graph.completed`, `graph.prevented`, `graph.ready`,
   `graph.waiting`).

## Offline replay command

```bash
pnpm --filter @ctr/model-registry exec vitest run test/triple-vote-order-corpus.test.ts --maxWorkers=1
```

## Evidence limits

- Synthetic offline corpus only: uses deferred local callbacks and a single
  synthetic PR snapshot (`Guard input`), with no live vendor calls, network I/O,
  or production corpus.
- Fixed trusted selections only: does not test pool fallback, registry readback,
  provider authority, or runtime substitution outside what the smoke runner
  checks.
- Exercises only the pinned `all` strategy fixture in
  `workflow-triple-consensus-v1.json`; it does not introduce a new consensus
  strategy or register a production preset.
- Owner decisions remain open for the three approved independent vendor routes,
  their data and spend terms, and the production gate policy when an approved
  vote is unavailable.
