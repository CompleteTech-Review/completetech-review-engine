# Source Freshness Evaluation Corpus v1

Offline versioned fixtures for evaluating DataSteward's `compareDbtSourceFreshness` check on weakened dbt source freshness guarantees.

## Layout

- `corpus.json` — paired `base` and `head` caller-decoded dbt source freshness manifests only (no expected labels).
- `labels.json` — independently authored expected findings, diagnostics, and scoring eligibility, keyed by `id`.
- `packages/evidence/test/source-freshness-corpus.test.ts` — replays every case through `compareDbtSourceFreshness`, validates case IDs, scores exact matches once each, reports precision, recall, and unscored cases, and verifies that the scorer detects a wrong label.

## Cases

| Case ID                                     | Scored | Purpose                                                                                             |
| ------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------- |
| `mixed-packages-warn-removed-error-relaxed` | yes    | Separate packages with a colliding table name; removes `warn_after` and relaxes `error_after` once. |
| `explicit-clearing`                         | yes    | Sets resolved `freshness: null`, removing both `warn_after` and `error_after`.                      |
| `unavailable-inherited-metadata`            | no     | Unresolved inherited metadata, omitted `freshness`, and omitted threshold stay distinct from loss.  |
| `equivalent-units-clean`                    | yes    | Equivalent durations in `minute`, `hour`, and `day` units remain unchanged.                         |
| `corrected-revision-clean`                  | yes    | Restores the weakened thresholds from the mixed-package case using minute units.                    |
| `independent-clean-changes`                 | yes    | Tightening, newly added thresholds, retired sources, and newly added sources with disabled config.  |

## Replay

Run from the repository root with a single worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/source-freshness-corpus.test.ts --maxWorkers=1
```

## Limitations

- Fixtures are synthetic, caller-decoded manifest records; this corpus does not parse dbt YAML/SQL, resolve project inheritance from disk, or run freshness queries.
- All findings and diagnostics are emitted with `evidenceLevel: 'model_inferred'`.
- Cases with unavailable effective or inherited metadata are reported as unscored cases and excluded from precision/recall denominators so uncertainty is never conflated with a removed threshold.
- These local results cannot establish an approved per-agent evaluation floor or change the external evaluation gate. Quality targets must be recorded by the owner in the program ADR (#413) and enforced by the external `completetech-review-evals` harness.
