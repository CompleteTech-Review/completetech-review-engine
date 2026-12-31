# ScaleArchitect cache eviction eligibility corpus v1

The [five synthetic PRs](../../fixtures/evaluation/eviction-eligibility-v1/corpus.json)
exercise the existing [offline reviewer](../architecture/cache-eviction-eligibility.md).
Each PR supplies normalized inputs for one bounded cache and a separately authored
literal label. The test passes only the input to `reviewCacheEvictionEligibility`.

| PR     | Proposed configuration                                    | Expected observation                    |
| ------ | --------------------------------------------------------- | --------------------------------------- |
| pr-101 | Switch to expiry-only and remove the last expiring family | `expiry-only-without-expiring-families` |
| pr-102 | Make the same switch and keep one expiring family         | `eligible`                              |
| pr-103 | Leave expiry-only unchanged with zero expiring families   | `no-eligible-entries`                   |
| pr-104 | Explicitly disable eviction                               | `explicit-no-eviction`                  |
| pr-105 | Make the switch with a partial inventory                  | `evidence-incomplete`                   |

## Replay

Run from the repository root with Node 24 and pnpm.

```sh
pnpm --filter @ctr/evidence exec vitest run test/eviction-eligibility-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest checks version `1.0.0` and every observation against its PR label, including
environment, resource, both policy modes, change flag, family counts, evidence gaps,
`model_inferred` level and ordered source roles, files and lines. The partial inventory
has the same visible families as pr-101. Its `family-inventory-incomplete` gap leaves
one cache unassessed and excludes it from both the controls and the score.

Only a new expiry-only policy with no expiring families counts as a defect. The
three assessed controls lack that transition. Only pr-102 establishes eligibility.
The scorer matches PR ID and the complete observation one to one. The local run
yielded **1 true positive, 0 false positives and 0 misses**. Precision was
1/(1+0) = 1.00 and recall was 1/(1+0) = 1.00.

Moving the pr-101 result to pr-102 preserves its scope and evidence but yields
0 true positives, 1 false positive and 1 miss (precision and recall 0). Changing
just the capacity, policy, inventory or family line has the same effect. A duplicate
result adds one false positive.

## Limits

The PR description supplies the removal history. The reviewer sees only the
proposed family inventory and the two policy modes. It cannot verify inventory
completeness, parse vendor settings or predict live cache pressure. One seeded
transition measures a narrow regression case. These results do not estimate
agent quality or set a floor. The companion corpus, owner decision on quality
targets and manifest or prompt regression gate remain outside this replay.
