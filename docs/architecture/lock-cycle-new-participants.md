# RaceWatch lock cycle new participants

`findLockCycleNewParticipants` is an internal, advisory Tier 0 helper for
RaceWatch that compares two caller-supplied `LockCycleSnapshot` inputs (`base`
and `head`) by reusing `findLockCycleWitnesses`.

## Comparison semantics

- Each snapshot is passed to `findLockCycleWitnesses`, which validates the
  observations and returns deterministic multi-actor cycle witnesses.
- Comparison uses only the returned `componentLocks` sets by caller-supplied
  canonical lock identity. It never parses summary prose and never infers
  historical absence from a missing witness.
- For each head witness, `newComponentLocks` lists locks in `componentLocks`
  that do not appear in any base witness's `componentLocks`.
- Each finding retains the `headWitness` with its actors and source locations
  and separates `newCycleLocks` (locks on the displayed witness path) from
  `newNonWitnessComponentLocks` (locks in the cyclic component that are not on
  that displayed path).
- Changes solely to the chosen witness path, actor locations, input order,
  duplicate observations, or merges of already-reported cyclic components with
  unchanged lock membership produce no findings. Acyclic tails attached to a
  cyclic component are also excluded because they are not part of
  `componentLocks`.

## Insufficient evidence and limits

- If either snapshot is incomplete (`complete: false`) or its witness search is
  truncated (`truncated: true`), the helper returns `status: 'insufficient'`
  with an empty `findings` array and preserves the underlying `baseComplete`,
  `headComplete`, `baseTruncated`, and `headTruncated` flags.
- Because `findLockCycleWitnesses` is bounded and suppresses single-actor
  witnesses without enumerating every simple cycle, a lock missing from the
  base returned witness set only means it was not in the reported base
  components, not that it was historically absent from all possible cycles.
- All results and findings carry `evidenceLevel: 'model_inferred'`. Observed
  lock order alone cannot establish a runtime deadlock.

This helper does not inspect source code, execute external tools, or change
package barrel exports.
