# Volume key coverage evaluation corpus v1

This directory holds a versioned synthetic evaluation corpus for the offline
`checkHelmVolumeKeyCoverage` helper in `@ctr/evidence`. It replays normalized
Helm output containing direct `configMap` and projected `projectedConfigMap`
volume references without rendering charts.

## Safety and scope

- Key names only: entries never include configuration values (`data`,
  `binaryData`, `stringData`, `value`, `values`) or Secrets (`secret`,
  `secretName`, `kind: "Secret"`, `sourceKind: "secret"`).
- Expected labels in `corpus.json` are authored independently of the
  implementation.
- Evidence is capped at `static_tool`.
- Execution code, external evaluation repositories, and release thresholds are
  not modified by this corpus.

## Cases and labels

Each case in `corpus.json` sets `determinate` to distinguish decidable outcomes
from unknown outcomes, and supplies an exact `expected` object covering
`status`, `evidenceCeiling`, all six finding lists, and `diagnostics`.

| Case ID                              | Determinate | Expected classification                                                            |
| ------------------------------------ | ----------- | ---------------------------------------------------------------------------------- |
| `direct-missing-one-key`             | `true`      | `missingKeys` (1 `missing-configmap-key` on direct `configMap` volume)             |
| `projected-missing-one-key`          | `true`      | `missingKeys` (1 `missing-configmap-key` on `projectedConfigMap` volume)           |
| `matching-names-across-namespaces`   | `true`      | `missingKeys` (1 finding in `beta`; matching ConfigMap in `alpha` is not reused)   |
| `complete-valid-projections`         | `true`      | No findings (direct and projected selections are all present)                      |
| `repeated-key-selections`            | `true`      | `missingKeys` (1 deduplicated finding despite repeated selections of the same key) |
| `optional-missing-key`               | `true`      | `optionalReferences` (1 `optional-missing-configmap-key`, 0 required misses)       |
| `unfiltered-mount`                   | `true`      | `unfilteredMounts` (1 `unfiltered-configmap-mount`, 0 required misses)             |
| `partial-unavailable-key-inventory`  | `false`     | `unavailableKeyInventories` (1 unknown inventory kept distinct from absence)       |
| `ambiguous-same-namespace-configmap` | `false`     | `ambiguousResources` (2 matching ConfigMap sources, no missing key guessed)        |
| `unresolved-omitted-namespace`       | `false`     | `unresolvedResources` (omitted namespace is never inferred to be `default`)        |
| `incomplete-render-inconclusive`     | `false`     | `status: "inconclusive"` with `render-unavailable` diagnostic                      |

Precision and recall are scored strictly on determinate cases using exact
workload, volume, source document, ConfigMap, key, optionality, and
`evidenceLevel` attribution. Unknown cases (`unavailableKeyInventories`,
`ambiguousResources`, `unresolvedResources`, and `inconclusive` renders) are
reported separately so unavailable evidence is never scored as absence.

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/volume-key-corpus.test.ts
```
