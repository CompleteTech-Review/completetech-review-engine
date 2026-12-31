# VisualGuard theme cycle membership corpus v1

Run the local replay from the repository root with Node 24 and pnpm installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-cycle-membership-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

[The fixture](../../fixtures/evaluation/theme-cycle-membership-corpus-v1/corpus.json)
pairs fictional token inventories with independently written labels for
[`analyzeDesignTokenThemeCycleDelta`](../architecture/design-token-theme-cycle-delta.md).
In `shared-loop`, the base follows `canvas → panel → surface → canvas`. Each
redirect replaces one member with a former dependent. The old loop counts as
repaired even when a new one appears.

| Theme | Override         | Effective cycle members | Dependents of the effective cycle  |
| ----- | ---------------- | ----------------------- | ---------------------------------- |
| day   | None             | canvas, panel, surface  | accent, badge, border, card, icon  |
| paper | Clear panel      | None                    | None                               |
| dawn  | canvas → card    | canvas, card, surface   | accent, badge, border, icon, panel |
| dusk  | panel → accent   | accent, canvas, panel   | badge, border, card, icon, surface |
| night | surface → border | border, panel, surface  | accent, badge, canvas, card, icon  |

The replay checks each theme alone and together. In the `rotated-repairs`
control, dawn, dusk and night each clear the same link they redirected above.
Substituting one repair at a time into `shared-loop` must remove exactly that
theme's introduced cycle and preserve every other record. The `literal-chain`
control follows aliases from `icon` to a literal at `surface` in day and through
`paper` to a literal at `white` in dusk. Neither path cycles.

## Local results

Vitest compares the entire result for each case, including inherited and repaired
cycles, completeness flags and evidence level. Only introduced cycles count as
regressions. Each observation can consume one label in its own case, matching
code, theme, file, identity, sorted members, downstream aliases and contributing
override edges including any previous alias.

Across three conclusive cases, 3 true positives, 0 false positives and 0 misses
give **precision 3/3 = 1.00** and **recall 3/3 = 1.00**. As a separate check,
swapping `canvas` with its dependent `badge` in the dusk label preserves the
member count but yields 2 matches, 1 miss and 1 extra.

Two inconclusive cases are checked separately and excluded from both denominators.
`incomplete-base` yields no cycle evidence. In `incomplete-theme`, the helper
skips dusk and still reports dawn's cycle. The entire case remains unscored.

These measurements cover normalized declarations only. They establish no
rendering outcome or agent quality target. Companion evaluation data, quality
floors and CI gates remain unchanged.
