# Theme gradient stop-order comparator

`packages/evidence/src/theme-gradient-stop-order.ts` is an internal offline helper that compares normalized design token gradients between two snapshots (`before` and `after`) to detect newly reversed adjacent stop ordering within each complete theme.

## Scope and evidence ceiling

- Outputs use `evidenceLevel: 'static_tool'` and `visualTestingClaimed: false`.
- Observations contain token, gradient, theme, and stop identifiers alongside resolved numeric positions, units, deltas, alias paths, and changed terminal alias sources.
- No screenshots, rendered pixels, browser interpolation guesses, or claims about visual test execution are produced.
- The helper stays internal and is not re-exported from `packages/evidence/src/index.ts`.

## Behavior

- Compares only gradients with matching `key` and identical ordered stop identifiers in complete themes present on both sides; incomplete themes and changed or added/removed gradients are reported as `unassessed`.
- Resolves supported local token `alias` chains within the same theme only.
- Preserves equal stop positions used for hard transitions (`lower <= upper` is valid; only strict `lower > upper` after `before` had `lower <= upper` is reported as a newly reversed pair).
- Preexisting reversals are skipped so only newly introduced reversals are reported.
- Refuses to guess implicit browser interpolation or convert units: missing positions (`missing-position`), missing units (`missing-unit`), mixed units (`mixed-units`), unresolved references (`unresolved-reference`), cycles (`alias-cycle`), and overly deep alias chains (`resolution-depth-limit`) are reported as `unassessed`.
- Enforces input, label, total-character, alias-depth, resolution-step, and output-count bounds via `THEME_GRADIENT_STOP_ORDER_LIMITS`.

## Running the suite

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-gradient-stop-order.test.ts --maxWorkers=1
```

## Limits

This check inspects caller-normalized declarations only. It does not invoke Stylelint or a pinned Tier 0 sandbox tool pack, parse CSS stylesheets, render gradients in a browser, or establish visual quality floors. Those remain open for the owning issue work.
