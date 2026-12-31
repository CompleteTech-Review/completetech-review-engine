# Cargo dormant cycle activation corpus v1

The [fictional workspace](../../fixtures/evaluation/cargo-dormant-cycle-activation-corpus-v1/corpus.json)
has separate `ink` and `wash` loops in `amber` and `blue`. Selecting `studio/launch`
reaches `studio/bundle`, which leads to amber and optionally bridges to blue.
The replay varies the root and bridge independently and together. Adding the
blue return edge while both blue features are already reachable creates a
`new_cycle`. Adding the bridge to an existing dormant loop makes it
`newly_reachable`.

The replay walks both graphs from their roots, identifies two-node cycles by
reciprocal edges, and checks each witness from a head root through the closing
edge. Four positive cases yield four newly reachable loops and one new cycle.
Four clean cases yield only `dormant` or `pre_existing_reachable` groups.
An unknown package in a base or head root makes two further comparisons
incomplete. Both must return diagnostics and no groups, and neither is scored.

Each positive matches once by case, status, ordered package and feature pairs,
and full witness. The [comparator](../architecture/cargo-feature-cycle-reachability.md)
produced these local results.

| Expected labels                       |  TP |  FP | Misses |  Precision |     Recall |
| ------------------------------------- | --: | --: | -----: | ---------: | ---------: |
| Original                              |   5 |   0 |      0 | 5/5 = 1.00 | 5/5 = 1.00 |
| Amber replaces blue in `both-changes` |   4 |   1 |      1 | 4/5 = 0.80 | 4/5 = 0.80 |

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-dormant-cycle-activation-corpus.test.ts --maxWorkers=1
```

This measures static graph evidence only. No Cargo process, external corpus or
model ran. An ArchGuard quality floor and regression gate remain separate work.
