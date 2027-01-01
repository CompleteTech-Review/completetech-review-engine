# dbt unit test input column drift

`packages/evidence/src/dbt-unit-input-column-drift.ts` is an internal offline
helper that compares retained dbt model unit test inputs expressed as literal
row mappings (`format: 'rows'`) against caller-normalized upstream column
contracts.

## Scope and resolution rules

- Each input is matched across `base` and `head` by exact `(project, testName, input, referenceId)` identity.
- Upstream references resolve strictly by project and either versioned/unversioned model identity (`model.<project>.<name>` or `model.<project>.<name>.v<version>`) or source identity (`source.<project>.<sourceName>.<name>`). Unversioned refs never fall back to versioned contracts.
- Only explicitly supplied key names in each literal row mapping (`Object.keys(row)`) are inspected. Row values are never read, retained, or emitted.
- A finding (`unit-input-column-removed`) is emitted when a key supplied in a retained `head` row resolved in the `base` upstream contract and is absent from a complete `head` upstream column inventory.
- Sparse fixtures that omit removed columns and empty literal inputs (`rows: []`) produce no findings.
- Each input is evaluated independently so a matching column in another input never masks drift.

## Inconclusive cases

The helper reports `status: 'inconclusive'` with a diagnostic when a retained
input cannot be evaluated conclusively:

- `sql-fixture`: the input fixture uses `format: 'sql'` on `base` or `head`.
- `unknown-reference`: no exact upstream column contract exists on `base` or `head`.
- `incomplete-contract`: the `head` contract is incomplete, or a key in `head` is absent from an incomplete `base` contract.

Conclusive findings from other inputs in the same snapshot are still reported.

## Verification

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-unit-input-column-drift.test.ts --maxWorkers=1 --reporter=verbose
```

## Boundaries

All results emit only `evidenceLevel: 'model_inferred'` without row values.
This helper performs no database access, no dbt execution, and no changes to
severity policy. It does not parse dbt YAML or SQL directly and remains internal
to `@ctr/evidence`.
