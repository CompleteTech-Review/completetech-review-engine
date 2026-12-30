# Dimension unit corpus v1

The six synthetic cases in
`packages/evidence/test/fixtures/evaluation/dimension-unit-corpus-v1/corpus.json`
replay `compareDesignTokenUnits` independently of token type changes. Expected
labels are hand-authored from the scenarios independently of the helper
implementation. Keep case IDs and label meanings stable within version 1; create
a new corpus version for incompatible changes.

Cases cover:

- `deep-alias-and-stable-theme` (`change`): `space.panel` resolves three aliases
  away to `space.unit`, changing from `px` to `rem` in theme `light`, while the
  same token key stays `px` in theme `dark` (1 expected unit change).
- `theme-rename-explicit-mapping` (`change`): theme `classic` mapped explicitly
  via `afterTheme: "modern"` where `space.gutter` changes from `px` to `rem`
  (1 expected unit change).
- `two-distinct-source-usages` (`change`): `src/card.css:14` and
  `src/modal.css:29` both reference `radius.dialog` (`px` to `em`) in theme
  `brand` (2 expected unit changes).
- `unit-preserving-retargeting` (`clean`): `space.card` retargets from
  `space.legacy` (`px`) to `space.v2` (`px`) with no unit change (0 expected
  changes, 0 unresolved).
- `corrected-revision` (`clean`): `space.header` resolves to `rem` in both
  revisions (0 expected changes, 0 unresolved).
- `incomplete-and-unresolved-chains` (`unknown`): incomplete theme `partial`,
  missing alias target `space.missing`, and alias cycle on `space.loop` produce
  4 unresolved diagnostics and 0 unit changes, kept separate from clean cases.

Run locally from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dimension-unit-corpus.test.ts --maxWorkers=1
```

What this replay proves:

- Observations are matched one to one on exact usage (`theme`, `file`, `line`,
  `key`), `beforeTheme`, `beforeTerminalUnit`, `afterTheme`, and
  `afterTerminalUnit` for unit changes, and on `code`, `side`, `theme`, `file`,
  `line`, `key`, and `reference` for unresolved entries.
- Precision and recall are reported with explicit denominators
  (`precisionDenominator = TP + FP`, `recallDenominator = TP + misses`),
  returning `null` when a denominator is zero.
- Perturbing an expected terminal unit label produces 1 false positive (extra)
  and 1 miss (`precision: 0.5`, `recall: 0.5`), and duplicate actual
  observations cannot consume the same label twice.
- Unknown cases (incomplete theme, missing reference, alias cycle) are scored
  and bucketed separately from clean cases.

Measured scores on corpus v1:

- `changes`: 4 true positives, 0 false positives, 0 misses, precision `4/4` (1),
  recall `4/4` (1).
- `unresolved`: 4 true positives, 0 false positives, 0 misses, precision `4/4`
  (1), recall `4/4` (1).

This measures local `compareDesignTokenUnits` helper behavior only on
synthetic normalized inputs. It does not perform visual rendering or make
pixel-level claims, does not run Stylelint or VisualGuard, and leaves agent
evaluation floors and CI gates unchanged.
