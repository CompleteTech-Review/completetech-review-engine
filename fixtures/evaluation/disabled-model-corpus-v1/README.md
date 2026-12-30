# Disabled Model Corpus v1

Synthetic, versioned evaluation fixtures for offline replay of `compareDbtDisabledModels` (DataSteward Tier 0 model-disablement comparison). No dbt binary is executed, no warehouse is accessed, and release thresholds are unchanged.

## Case kinds and labels

Each entry in `corpus.json` carries independently authored expected labels and one of three `kind` values:

- **`determinate`** — Base and head share `project_id` and `target_id` and every head model includes `depends_on.nodes`. Expected `disabledModels`, `missingModelIds`, `diagnostics` and `evidenceLevel` (`model_inferred`) are checked verbatim, and one-to-one precision and recall are scored over the labeled observations.
  - `upstream-disabled-with-dependents`: newly disabled upstream model with two direct enabled dependents (`fct_revenue`, `int_orders`), one transitive enabled dependent (`mart_orders`, excluded because only direct dependents are reported) and one already-disabled dependent (`tmp_orders_off`, excluded).
  - `newly-disabled-dependent`: both upstream (`stg_customers`) and its direct dependent (`dim_customers`) transition from enabled to disabled; `mart_customers` is attributed only to its direct parent `dim_customers`.
  - `missing-head-record`: a base model absent from head is listed under `missingModelIds`, never as explicitly disabled.
  - `already-disabled-control`: a model disabled in both base and head produces no new disablement or missing record.
- **`unknown`** — Impact reporting cannot be proven complete and is reported separately from precision/recall denominators.
  - `incomplete-dependency-metadata`: `rpt_payments` omits `depends_on`, so `dependent_model_ids` is empty and `diagnostics` contains `incomplete-dependency-data`.
- **`rejected`** — Invalid cross-context inventory pairs must throw.
  - `mismatched-project-context`: differing `project_id` values.
  - `mismatched-target-context`: differing `target_id` values.

## Evidence attribution

All results from `compareDbtDisabledModels` carry `evidenceLevel: "model_inferred"` both at the top level and on each `disabledModels` entry. These fixtures verify caller-supplied normalized records only and do not imply dbt compilation, execution or warehouse checks ran.

## Local Vitest command

From the repository root (single worker):

```bash
pnpm --filter @ctr/evidence exec vitest run test/disabled-model-corpus.test.ts --maxWorkers=1
```
