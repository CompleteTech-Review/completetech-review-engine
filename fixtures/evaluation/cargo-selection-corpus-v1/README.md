# Cargo Selection Corpus v1

Synthetic, offline evaluation fixtures replayed through `compareCargoFeatureEdges`
(`packages/evidence/src/cargo-feature-edges.ts`). All expected results, diagnostics,
and evidence attributions in [`corpus.json`](corpus.json) are authored independently
of the implementation according to [`docs/architecture/cargo-feature-edges.md`](../../../docs/architecture/cargo-feature-edges.md).
Cargo is never invoked.

## Categories and labels

Each case declares a `category` and an exact `expected` object:

- **`determinate`**: Both observations are trusted `tool` snapshots with matching
  selections (after deduplicating and sorting `features`), complete resolve graphs
  with `dep_kinds`, and unambiguous canonical correspondence.
  - Expected `status`: `'compared'`
  - Expected `complete`: `true`
  - Expected `evidenceCeiling`: `'static_tool'`
  - Expected `evidenceLevel`: `'static_tool'`
  - Expected `diagnostics`: `[]`
  - Expected `edges`: full sorted list of edge records including `status`, `from`,
    `to`, `kind`, `target`, `optional`, and `basePackageIds` / `headPackageIds`
    attribution.
- **`unknown`**: Uncertainty rules require refusing `static_tool` attribution.
  - Expected `status`: `'inconclusive'`
  - Expected `evidenceCeiling`: `'static_tool'`
  - Expected `evidenceLevel`: `null`
  - Expected `edges`: `[]`
  - Expected `diagnostics`: exact sorted diagnostic entries (`selection_mismatch`,
    `missing_dep_kinds`, etc.).
  - Unknown cases are counted separately and excluded from precision/recall.

Precision and recall are scored over **change-edge labels** (`added`,
`newly_enabled_optional`, `removed`) across determinate cases only, keyed by
`(caseId, status, from, to, kind, target, optional)`. Unchanged `present_in_both`
edges are still asserted exactly on every determinate case so spurious churn or
missing attribution fails the test.

## Cases

| Case ID | Category | What it exercises | Expected change positives |
| --- | --- | --- | --- |
| `optional-edge-fixed-target` | `determinate` | Opaque package IDs mapped across versions; enables optional `telemetry-opt` on `cfg(target_os = "linux")` | 1 (`newly_enabled_optional`) |
| `dependency-kind-switch` | `determinate` | Switches `harness-util` from `dev` to `normal` while preserving a `cfg(unix)` `build` edge | 2 (`added` normal, `removed` dev) |
| `dual-version-retention` | `determinate` | Retains `codec@1.2.0` and `codec@2.0.0` simultaneously while unifying a renamed `adapter` import | 0 |
| `import-rename-reordered-features` | `determinate` | Import rename (`wire_legacy` -> `wire_modern`) with duplicate/reordered feature lists | 0 |
| `target-selection-mismatch` | `unknown` | Base and head target triples differ (`selection_mismatch` on `target`) | excluded (unknown) |
| `missing-dep-kinds` | `unknown` | Head resolve node omits `dep_kinds` (`complete: false`, `missing_dep_kinds`) | excluded (unknown) |

## Run locally

From the repository root (with Node 24 and pnpm installed):

```bash
pnpm --filter @ctr/evidence exec vitest run test/cargo-selection-corpus.test.ts --maxWorkers=1
```

This command runs offline without Cargo, Docker, or external evaluation repositories.
It does not alter release thresholds or execution behavior.
