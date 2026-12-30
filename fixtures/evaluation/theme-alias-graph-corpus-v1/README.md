# Theme alias graph corpus v1

Versioned synthetic fixtures for replaying offline design-token alias cycle
comparisons through `compareTokenAliasCycles` in `@ctr/evidence`.

## Fixture files

- `corpus.json`: version `1` fixture suite with determinate and unknown cases.
- Expected labels in `corpus.json` are authored independently of the
  implementation.

## Labels

Each case includes:

- `category`: `determinate` (scored for precision and recall) or `unknown`
  (reported separately, excluded from precision/recall denominators).
- `expected`: exact `TokenAliasCycleDiagnostic` objects expected from
  `compareTokenAliasCycles`:
  - `code`: always `new-alias-cycle`
  - `theme`: exact theme name (themes are isolated graphs; identical token
    names in unrelated themes are scored separately)
  - `themeFile`: after-revision file path attributed to the diagnostic
  - `memberKeys`: sorted keys that belong strictly to the cycle itself
  - `downstreamAliases`: sorted keys of defined tokens whose alias chains enter
    the cycle (upstream/dependent tokens — never counted in `memberKeys`; the
    field name matches the comparator output)
- `unknowns`: themes whose cycle status cannot be determined because either
  the `before` or `after` inventory is marked `complete: false`.

## Cases

| Case id                                      | Category    | What it checks                                                              |
| -------------------------------------------- | ----------- | --------------------------------------------------------------------------- |
| `self-reference`                             | determinate | A single token aliasing itself produces a 1-member cycle.                   |
| `longer-cycle`                               | determinate | A 3-token loop produces a cycle with all 3 sorted members.                  |
| `chain-entering-cycle`                       | determinate | Upstream tokens entering a cycle appear only in `downstreamAliases`.        |
| `existing-cycle-reordered-declarations`      | determinate | Reordering declarations of an existing cycle produces no new diagnostic.    |
| `reused-token-names-across-unrelated-themes` | determinate | Shared token names across themes stay isolated; only the cyclic one fires.  |
| `repaired-cycle`                             | determinate | Breaking an existing cycle produces no diagnostic.                          |
| `cross-theme-unresolved-alias`               | determinate | Aliases targeting keys only in another theme do not resolve into a cycle.   |
| `incomplete-theme-inventories`               | unknown     | Incomplete before/after themes emit no diagnostics and are tracked separate.|

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/theme-alias-graph-corpus.test.ts
```

This is an offline synthetic evaluation harness only; it does not change
execution behavior, external evaluation repositories, or release thresholds.
