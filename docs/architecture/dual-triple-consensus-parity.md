# Dual and triple consensus parity

`packages/model-registry/test/dual-triple-consensus-parity.test.ts` compares
`runIndependentDualSmoke` (`docs/examples/workflow-independent-dual-v1.json`)
and `runTripleConsensusSmoke` (`docs/examples/workflow-triple-consensus-v1.json`)
against a common synthetic PR corpus (`guard-null` and `bound-retry`).

## What is verified

- **All-strategy parity when the third vote agrees**: for all 9 ordered pairs
  of `(deep, verifier)` votes from `agree`, `disagree`, and `abstain`, dual and
  triple produce the same consensus outcome (`accepted` only when both shared
  votes are `agree`, otherwise `unresolved`). Triple increments `agree` and
  `total` by 1 and leaves `missingPredecessors` empty.
- **Dissenting or abstaining third vote**: injecting `disagree` or `abstain` on
  `third` flips an accepted dual pair `('agree', 'agree')` to `unresolved` and
  keeps all other 8 pairs `unresolved`.
- **Missing or rejected results prevent the join**: returning `null` or
  rejecting on `third` in triple—or rejecting on `deep` or `verifier` in either
  runner—prevents `consensus` and `finish` (`consensus: null`,
  `graph.prevented: ['consensus', 'finish']`, `graph.ready: []`,
  `graph.waiting: []`) and records the failed branch as `failed`.
- **Recorded evaluation vs affirmative vote**: the two fixtures have different
  graph outcomes and are asserted separately.
  - `runIndependentDualSmoke` unconditionally records `consensus` as
    `succeeded` after evaluation and leaves `finish` in `graph.ready` even when
    `consensus.outcome === 'unresolved'`. That `ready` state indicates a
    recorded evaluation, not an affirmative vote.
  - `runTripleConsensusSmoke` records `consensus` as `succeeded` only when
    `consensus.outcome === 'accepted'` (and completes `finish`), and records
    `consensus` as `failed` with `finish` in `graph.prevented` when
    `consensus.outcome === 'unresolved'`.
- **Actual settlement order**: controlled deferred promises start all branches
  before any branch settles. The test varies settlement order across both dual
  permutations (in concurrent mode) and triple permutations (all 6 orders for
  invariance checks), asserting identical consensus and graph outcomes while
  confirming distinct settlement-order ledger traces in triple.
- **Isolated PR content**: mutating the caller's source snapshot and each
  callback's `input` after entry confirms `deep`, `verifier`, and `third`
  receive distinct object references containing equivalent snapshots of the
  original PR entry.

No registry selection, authorization logic, or production preset registration
is changed.

## Offline replay command

```bash
pnpm --filter @ctr/model-registry exec vitest run test/dual-triple-consensus-parity.test.ts --maxWorkers=1
```

## Limits of local evidence

- Synthetic offline corpus only (`guard-null` and `bound-retry`) with controlled
  deferred callbacks; no live provider calls, network I/O, or production corpus.
- Fixed trusted `IndependentVoteSelection` values only; does not exercise
  registry selection, pool fallback, provider authority, credential resolution,
  or tenant authorization.
- Exercises only the pinned `all` strategy fixtures; does not introduce a new
  consensus strategy, workflow interpreter, durable execution, or production
  preset registration.
- Owner decisions remain open for #449 and #450: approved independent vendor
  routes, data and spend terms, production gate policy when an approved vote is
  unavailable, critical-change corpus ownership, and parity against the
  unavailable original specification.
