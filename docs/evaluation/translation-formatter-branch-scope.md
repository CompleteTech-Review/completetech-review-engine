# Translation formatter branch-scope evaluation v1

This note evaluates a LocaleGuard blind spot in message-wide scoring using
caller-normalized FormatJS observations stored in
`fixtures/evaluation/translation-formatter-branch-scope-v1/corpus.json`.
No ICU parser is added; inputs are already parsed observation trees.

From the repository root, run the focused check with a single worker:

```sh
pnpm --filter @ctr/evidence exec vitest run test/translation-formatter-branch-scope.test.ts --maxWorkers=1 --reporter=verbose
```

## Cases

| Case                                 | Determinate | Message-wide counts | Placeholder parity   | Branch arguments                                                                    | Branch multiplicity                                                | Requires branch evidence |
| ------------------------------------ | ----------- | ------------------- | -------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------ |
| `numeric-date-branch-move`           | yes         | equal               | clean                | `misplaced-argument` (`dueDate:date` in `select:mode` → `summary`)                  | `dropped-occurrence` (`detail`), `repeated-occurrence` (`summary`) | yes                      |
| `numeric-date-same-name-branch-swap` | yes         | equal               | clean                | 2× `misplaced-argument` (`value:date` in `numeric`, `value:number` in `scheduled`)  | 2× `dropped-occurrence`, 2× `repeated-occurrence`                  | yes                      |
| `nested-select-arm-move`             | yes         | equal               | clean                | `misplaced-argument` (`renewal:date` in `select:tier=free`, `select:region` → `eu`) | `dropped-occurrence` (`us`), `repeated-occurrence` (`eu`)          | yes                      |
| `balanced-branch-loss-and-duplicate` | yes         | equal               | clean                | clean (`amount:number` already existed in `detail`)                                 | `dropped-occurrence` (`summary`), `repeated-occurrence` (`detail`) | yes                      |
| `clean-sibling-reorder`              | yes         | equal               | clean                | clean                                                                               | clean                                                              | no                       |
| `unavailable-syntax`                 | no          | n/a                 | `syntax-unavailable` | inconclusive (`syntax-unavailable`)                                                 | inconclusive (`syntax-unavailable`)                                | no                       |

## Scoring and limits

- Only determinate branch labels are scored. `unavailable-syntax` is asserted as
  inconclusive and excluded from precision and recall totals.
- Diagnostics are matched one to one by all fields, including exact `selectorPath`,
  `targetSelector`, `argument`, and `kind`.
- A scorer check perturbs `targetSelector` on `numeric-date-branch-move` and confirms
  `precision = 0`, `recall = 0` (`TP = 0`, `FP = 1`, `misses = 1`), and that a
  duplicate emitted diagnostic consumes the label only once.
- `balanced-branch-loss-and-duplicate` shows that message-wide occurrence counts,
  placeholder parity, and even `compareIcuBranchArguments` alone stay clean when the
  moved argument already had an origin in the target branch; branch-scoped
  multiplicity (`compareIcuArgumentMultiplicity`) is required to catch it.
- These are synthetic offline checks on bounded helper outputs. They do not change
  external evaluations (`completetech-review-evals`), production thresholds, or
  LocaleGuard agent behavior.
