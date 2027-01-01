# AccessFirst composite role ownership corpus v1

The [required owned roles evaluator](../architecture/aria-required-owned-roles.md)
already checked direct and nested paths and stopped at mapped composites. This
local replay tests whether its diagnostics follow the owner when only one edge
changes. The [fixture](../../fixtures/evaluation/composite-role-ownership-corpus-v1/corpus.json)
contains seven seeded trees and two clean trees, hand-labeled before replay.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/composite-role-ownership-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

## What changes between trees

Two listboxes share a tree with one option. Moving that option from left to
right preserves every node ID and role. The two unmet alternatives (`option`
and `group → option`) move from the right listbox to the left. The nested pair
repeats the transfer between the listboxes' groups. Adding a button to the empty
listbox and an option elsewhere leaves both omissions intact.

A generic wrapper also fails the nested path. Changing its role to `group`
satisfies the left listbox while the right owns its option directly. The other
clean case satisfies a row with a `rowheader` instead of a `gridcell`.

The synthetic grid rule deliberately asks for `row → gridcell` while also
mapping `row` as a composite. The row owns the cell, so only the grid receives a
diagnostic. This tests the traversal boundary even when the role names line up.

## Local results

Each unmet alternative counts once. A match consumes one label with the same
case, owner ID, owner role, ordered path, WCAG references, mapping version and
Tier 0 static evidence. All nine results must be complete. Clean cases expect
zero diagnostics. Precision divides matches by observations and recall divides
matches by labels.

| Replay                                 | Matches | Extras | Misses | Precision | Recall |
| -------------------------------------- | ------: | -----: | -----: | --------: | -----: |
| Original                               |      13 |      0 |      0 |      1.00 |   1.00 |
| Swap owners across the direct pair     |       9 |      4 |      4 |      9/13 |   9/13 |
| Exchange WCAG references between paths |      11 |      2 |      2 |     11/13 |  11/13 |
| Replace one path with a duplicate      |      12 |      1 |      1 |     12/13 |  12/13 |

These measurements cover only `evaluateAriaRequiredOwnedRoles` on complete,
normalized synthetic trees. They do not verify markup extraction, ownership
resolution, browser behavior, mapping authority or WCAG conformance. External
evaluation, an owner-approved AccessFirst quality floor and a regression gate
remain outside this replay.
