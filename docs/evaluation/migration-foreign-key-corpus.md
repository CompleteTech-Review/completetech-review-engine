# Migration foreign key corpus v1

`fixtures/evaluation/migration-foreign-key-corpus-v1/corpus.json` is a fictional,
offline corpus for `compareMigrationForeignKeys` in
`packages/evidence/src/migration-foreign-key-delta.ts`. It qualifies the removal
comparison independently of the foreign key action and validation suites. No SQL
is parsed or executed, and no live database contents are inspected or assumed.

The corpus contains seven exact, independently labeled cases:

- `removed-composite-relationship`: a composite foreign key on `sales.orders`
  referencing `crm.customers` is removed while an unrelated foreign key survives;
  unsorted migration coordinates are verified to be reported in sorted order.
- `surviving-same-name-other-schema`: identically named foreign keys exist in
  `sales` and `archive` schemas; only `sales.orders` loses its relationship
  while `archive.orders` survives.
- `swapped-column-pairing`: the same source and target column names remain, but
  their pairing is swapped, removing the original structural relationship.
- `reordered-declarations`: foreign key entries and paired columns of a
  composite foreign key are reordered consistently with no removal.
- `changed-constraint-name`: only the constraint name changes while tables and
  paired columns stay identical.
- `corrected-final-snapshot`: the final corrected snapshot retains the original
  relationship under a new constraint name and reordered column pairs.
- `incomplete-collection`: the `after` inventory is marked `complete: false`, so
  an apparently missing composite foreign key cannot be confirmed or scored as
  clean.

The Vitest replay in
`packages/evidence/test/migration-foreign-key-corpus.test.ts` requires exact
case coverage. It matches removal observations one to one by schema-qualified
source table, schema-qualified target table, and paired `(source, target)`
columns, ignoring constraint names and consistent pair ordering. It also checks
exact removal counts, exact sorted migration source coordinates against
`labels.sourceAttribution`, and static provenance
(`validatorVersion: "1.0.0"`, `maxEvidenceLevel: "static_tool"`). Deliberately
wrong labels (empty expectation, wrong schema, swapped column pairing, and
duplicate expectation) are rejected by the matcher.

On the six conclusive cases, the recorded fixture result is **precision 1.00**
and **recall 1.00** (three true positives, zero false positives, zero false
negatives). The `incomplete-collection` case is reported separately as an
unavailable comparison (`conclusive: false`, zero diagnostics) and excluded from
the precision and recall denominator so it cannot be scored as clean.

These figures measure only this small authored fixture against the deterministic
comparison helper. They are not a per-agent quality floor, a claim about live
SQL parsing or database state, or a change to CI policy. Quality floors and CI
regression policy remain unchanged and require an owner decision.
