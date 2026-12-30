# Alert Identity Corpus v1

Versioned synthetic fixtures for offline replay of `comparePrometheusAlertCollisions`
(`@ctr/evidence`). This corpus measures newly colliding Prometheus alert declarations
by exact static label sets without invoking `promtool`.

## Expected labels and scoring

Expected outputs in `corpus.json` are authored independently as static JSON records
matching the helper contract (`validatorVersion: "1.0.0"`, `evidenceCeiling: "static_tool"`).
Cases are split into two categories:

- **Determinate (`category: "determinate"`)**: scored for precision and recall on exact
  collision group keys (`source`, `alert`, canonical sorted `labels`, `declarationCount`,
  sorted `locations`, and `locationsTruncated`).
  - `identical-names-different-groups` (positive): same source, alert name, and labels across
    two groups/files newly colliding in `head`.
  - `reordered-labels-permutation` (positive): equivalent static label sets with keys in
    different orders collapse to one canonical collision group without double counting.
  - `additional-colliding-source` (positive): a third declaration drops its distinguishing
    label and joins an existing two-way collision; all three contributing locations are reported.
  - `unchanged-collision` (negative): an existing collision identical in `base` and `head`
    is not reported as new.
  - `disambiguating-labels` (negative): alerts with the same name and source remain distinct
    when their static label sets differ.
  - `recording-rule-same-name` (negative): a recording rule sharing name, source, and labels
    with an alert rule is excluded from alert collisions.
- **Unknown (`category: "unknown"`)**: reported separately and excluded from determinate
  precision/recall denominators.
  - `dynamic-labels-uncertain`: Go template delimiters (`{{`/`}}`) in a static label value
    yield `status: "uncertain"` with `reason: "dynamic_labels"` and exact `dynamicDeclarations`.
  - `incomplete-inventory-uncertain`: `base.status === "incomplete"` yields `unavailable: ["base"]`.
  - `omitted-inventory-uncertain`: `head.status === "omitted"` yields `unavailable: ["head"]`.
  - `parse-failed-inventory-uncertain`: both sides `parse_failed` yields `unavailable: ["base", "head"]`.

## Scope and limits

- Evidence ceiling is `static_tool`; `promtool` is never invoked.
- Expected labels reflect caller-normalized static inventories only and do not verify
  PromQL output labels, runtime time series, or Alertmanager deduplication.
- No execution code, external evaluation repositories, or release thresholds are modified.

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/alert-identity-corpus.test.ts --maxWorkers=1
```
