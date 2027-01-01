# AccessFirst range defaults parity corpus v1

The versioned synthetic inventory in `fixtures/evaluation/range-defaults-parity-corpus-v1/corpus.json` is translated into inputs for the unchanged `aria-range-semantics` and `aria-range-consistency` modules. It covers explicit decimal endpoints, reversed limits, out-of-range values, two controls at different columns on one line, role-default inference, omitted bounds with unknown defaults, a dynamic bound and indeterminate progress. Seeded cases have hand-labeled diagnostics for each module; clean cases have no diagnostic labels. The role-default case intentionally expects a violation only from semantics, which can use caller-supplied defaults.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/range-defaults-parity-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Each observation is matched one to one to its module's hand labels by case ID, path, line, column and diagnostic code. The five labels for semantics score 5 true positives, 0 false positives and 0 misses (precision 5 / 5 = 1; recall 5 / 5 = 1). Consistency has four labels and scores 4 true positives, 0 false positives and 0 misses (precision 4 / 4 = 1; recall 4 / 4 = 1); the role-default-only finding is not in its denominator. Empty clean cases contribute no labels; unknown-default omission, dynamic input and indeterminate progress are separately checked for their module-specific states, and the dynamic consistency case records incomplete evidence. A deliberately perturbed code label produces 0 / 1 precision and recall, confirming a scoring miss is visible.

These denominators describe only this small synthetic local replay. They do not establish a per-agent quality floor, external dataset result or CI gate. External evaluation, quality floors and CI gates remain open for their owners.
