# Target fallback corpus v1

Offline synthetic evaluation corpus for PlatformScout's `checkBrowserFeatureFallbacks` helper.

## Files

- `cases.json` — Versioned input fixtures with tiny synthetic support tables (`synth-rev-1`,
  `synth-rev-2`) and two browser targets (`alpha@1`, `beta@2`). Every case gives a primary feature
  two alternative fallback paths, one of which requires multiple features.
- `expected.json` — Independently authored target and path outcome labels kept separate from
  computed results.

## Cases

| Case ID                                  | Purpose                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `single-target-last-path-lost`           | Seeded break where `alpha@1` loses its last supported fallback path while `beta@2` stays supported. |
| `single-target-last-path-lost-corrected` | Corrected revision (`synth-rev-2`) restoring supported fallback paths for both targets.             |
| `clean-multi-feature-path-supported`     | Independent clean change with a supported multi-feature fallback path and alternate path.           |
| `clean-primary-supported-all-targets`    | Independent clean change where the primary feature and both fallback paths are supported.           |
| `table-revision-mismatch-unresolved`     | Table revision mismatch (`synth-rev-1` vs expected `synth-rev-2`); all paths stay unresolved.       |
| `absent-support-entries-unresolved`      | Absent support entries leave affected path/target outcomes unresolved (`missing-entry`).            |

## Replay

Run from the repository root with Node 24 and workspace dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/target-fallback-corpus.test.ts --maxWorkers=1
```

The test validates that `cases.json` and `expected.json` share the exact same unique case IDs
(rejecting missing or repeated IDs), runs `checkBrowserFeatureFallbacks` on every case, checks exact
primary and per-path/target outcomes, and scores definite incompatibilities separately from
unresolved paths with one-to-one exact matching.

## Limitations

- Uses tiny synthetic support tables and caller-normalized inputs; no browser execution, network
  lookup, or feature-detection parsing is performed.
- Measures only the offline `checkBrowserFeatureFallbacks` static projection, not full PlatformScout
  model/prompt review quality.
- These local results cannot establish an approved evaluation floor or change the external
  evaluation gate. Floor approval and regression gating remain owner decisions (see issue #545 and
  #413).
