# RaceWatch condition recheck corpus v1

[The corpus](../../fixtures/evaluation/condition-recheck-corpus-v1/corpus.json)
pairs five synthetic before and after control-flow graphs for
[`compareLockConditionPredicateRecheck`](../architecture/lock-condition-predicate-recheck.md).
Each operation waits for an item to take and for space to put an item.
The fixture records independently authored labels and witness paths.

| Case ID                       | What changes after the wait                                                     | Expected result                             |
| ----------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------- |
| `one-branch-bypass`           | Only the fast path skips the item check.                                        | One finding for `item-ready` in `rotate`    |
| `wrong-state-check`           | `transfer` checks space in the inbox before writing to the outbox.              | One finding for `space-ready` on the outbox |
| `loop-through-second-wait`    | `recycle` drops the item check on the return path around the loop.              | Two findings for `has-item`, one per wait   |
| `all-paths-rechecked`         | Each branch checks for an item before `take`, and `put` still checks for space. | No findings                                 |
| `incomplete-branch-inventory` | The caller marks the after graph incomplete despite an apparent bypass.         | One inconclusive result                     |

In the loop, `wait-item` reaches `take` directly. The path from `wait-space`
passes through `check-space`, `put` and `wait-item` before reaching the same
`take`. Both waits protect the same buffer. Checking `has-space` leaves
`has-item` unchecked, so the second path needs its own attribution.

The suite requires the exact set of unique case IDs. Within each case it
matches diagnostics one to one by code, operation, condition, state, predicate,
evidence level and path. It also walks each witness in the after graph to
verify the wait and use identities, every directed edge and the absence of a
matching predicate check on the protected state. Reversing node and edge order
preserves the reports, and comparison leaves the inputs unchanged.

Across four scored cases, including the clean case, the comparison produced
**4 true positives, 0 extras and 0 misses**. Precision was **1.0** and recall
was **1.0**. The one unavailable case returned `inconclusive` and contributed
to neither denominator. Changing just the operation, condition, state or
predicate of a single label produced one miss and one extra, with precision
and recall both zero. A duplicate diagnostic counted as an extra.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/condition-recheck-corpus.test.ts --maxWorkers=1
```

These offline results cover only the normalized graphs in this fixture.
Evidence remains `model_inferred`. The suite runs no concurrent program or
live model and makes no claim about production RaceWatch quality. External
datasets, CI gates and per-agent quality floors remain unchanged.
