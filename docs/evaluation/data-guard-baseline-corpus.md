# DataGuard deterministic baseline corpus v1

The seven independently authored synthetic cases in
`fixtures/evaluation/data-guard-baseline-v1/` label normalized before and after
column inventories for two schemas (`billing` and `audit`) that share the table
name `invoices`. Expectations are authored directly in the fixtures rather than
generated from the comparator. Case IDs and literal expected diagnostics are
versioned: use a new corpus version for incompatible changes. No database
migrations or database execution are involved.

The corpus covers:

- `dropped-column.json`: drops `billing.invoices.note` while keeping
  `audit.invoices.note` and adding `billing.invoices.external_ref` (1 expected
  `removed-column` diagnostic).
- `tightened-rename.json`: explicitly renames `billing.invoices.memo` to
  `summary` while tightening nullability to `false` (1 expected
  `tightened-nullability` diagnostic).
- `harmless-rename.json`: explicitly renames `billing.invoices.memo` to
  `summary` while preserving nullability (clean, 0 diagnostics).
- `additions-and-relaxed.json`: adds nullable columns in both schemas and
  relaxes `billing.invoices.note` to nullable (clean, 0 diagnostics).
- `corrected-revision.json`: follow-up to `dropped-column` that retains
  `billing.invoices.note` alongside `billing.invoices.external_ref` (clean, 0
  diagnostics).
- `multi-schema-mixed.json`: drops `audit.invoices.note` and tightens
  `billing.invoices.memo` in the same revision (2 expected diagnostics).
- `ambiguous-rename.json`: maps two distinct source columns in
  `billing.invoices` to the same target column; `compareMigrationColumns` must
  throw `conflicting rename` and the case is counted as rejected rather than
  clean.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/data-guard-baseline-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test enumerates the required case files and rejects missing files,
unexpected JSON files, duplicate IDs, and an empty corpus. It runs
`compareMigrationColumns` on each case without mutating inputs, verifies
provenance (`validatorVersion: '1.0.0'`, `maxEvidenceLevel: 'static_tool'`)
separately from diagnostic scoring, checks the full diagnostic payload, and
matches labels one to one by fully scoped column (`schema`, `table`, `column`)
and diagnostic `code`. It reports true positives, extras (false positives),
misses (false negatives), precision (`TP / (TP + extras)`), and recall
(`TP / (TP + misses)`), returning `null` when a denominator is zero. It also
verifies that changing a label's code or schema creates an extra and a miss, and
that duplicate diagnostics consume each label at most once.

Measured counts for corpus v1:

- Total cases: 7 (3 diagnostic cases, 3 clean cases, 1 rejected case)
- True positives: 4
- Extras (false positives): 0
- Misses (false negatives): 0
- Precision: 1
- Recall: 1

This is a small offline regression check of the standalone
`compareMigrationColumns` helper on synthetic normalized inventories. It does
not parse SQL, execute migrations, authenticate source references or inventory
completeness, or evaluate SQLFluff, the DataGuard model/specialist, or live
reviews. `compareMigrationColumns` remains standalone and unintegrated. The
companion evaluation repository, live pipeline harness, owner-approved quality
floor, and regression gate remain separate open work.
