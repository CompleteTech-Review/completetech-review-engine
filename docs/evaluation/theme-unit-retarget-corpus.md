# VisualGuard paired theme unit and retarget corpus v1

The synthetic fixture at `packages/evidence/test/fixtures/evaluation/theme-unit-retarget-corpus-v1/corpus.json` replays the alias terminal comparator and dimension unit comparator together. It includes a multi-hop consumer whose terminal changes while the unit stays `rem`, a stable terminal whose unit changes, and a multi-hop retarget that changes both terminal and unit. The same keys occur in a second theme with unchanged declarations, which checks that theme inventories stay independent. A separate cycle case repairs the chain in the head; its before-side evidence is recorded as unavailable, and the repaired head is a clean control. The stable-space consumer and dark-theme consumers are clean controls.

Expected labels are authored in the fixture without deriving them from comparator output. The replay matches each supported observation one to one by case, theme, consumer file/line/key and diagnostic kind. The paired edit case has 4 expected observations: 2 `terminal-retargeted` and 2 `dimension-unit-changed`. Replay measured 4 true positives, 0 false positives and 0 misses: precision is 4/4 = 1 and recall is 4/4 = 1. By kind, terminal retargeting is 2/2 for precision and recall; unit changes are 2/2 for precision and recall. Both denominators are explicit. The `layout-space` consumer produces both kinds and is counted twice, so one finding cannot hide a missed sibling. Changing one expected theme label yields 3 true positives, 1 false positive and 1 miss (precision 3/4 = 0.75; recall 3/4 = 0.75).

The cycle-repair case has two unavailable observations (the alias cycle and unit cycle on the before side). They are checked separately and excluded from precision and recall. The corpus does not call a repaired chain a unit or terminal change because there is no resolved before-side comparison. No observations are reported for unchanged controls, including identical keys in the dark theme.

Run locally from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-unit-retarget-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This measures behavior of two offline comparators on a small synthetic corpus. It does not measure VisualGuard model quality, real-world precision or recall, visual rendering, or provenance. It sets no quality floor and adds no CI gate. Companion evaluation data, quality floors and CI policy remain unchanged and open for their owners.
