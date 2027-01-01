# RaceWatch opposing lock order corpus v1

`fixtures/evaluation/opposing-lock-order-corpus-v1/corpus.json` is a small,
synthetic evaluation of `findLockOrderInversions`. Its independently authored
labels include canonical lock pairs, both actor witnesses, source paths and line
numbers. The cases cover several forward witnesses, exact repeated observations,
a corrected shared acquisition order, one actor observed taking both orders, and
an incomplete inventory containing opposing observations. Case IDs are fixed by
the test so additions or removals require an intentional corpus update.

## Local command

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/opposing-lock-order-corpus.test.ts --maxWorkers=1
```

The suite matches expected pair and witness labels one to one and confirms that
reversing observation input does not change findings. On complete cases it
produces 1 true positive, 0 extra findings and 0 misses (precision 1, recall 1).
Changing a pair label produces 1 extra and 1 miss (precision 0, recall 0). The
incomplete inventory is reported separately and excluded from complete-case
scores; it is not treated as a clean inventory.

This measures only the listed synthetic observations and this bounded projector.
All findings remain `model_inferred`. The cases do not reproduce or establish a
deadlock, inspect source code, measure production performance, or set release
thresholds. Production code, external datasets and release thresholds are
unchanged.
