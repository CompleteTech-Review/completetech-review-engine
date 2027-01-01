# Migration unique null treatment corpus v1

`fixtures/evaluation/unique-null-treatment-v1/corpus.json` is a fictional,
normalized, offline corpus for `compareMigrationUniqueNullSemantics` and an
explicit-case cross-check with `compareUniqueNullTreatment`. It uses no live
database, SQL parser, migration execution, or companion repository.

The nine cases cover both directions on an overlapping composite key, with an
identically named key in another schema; unchanged treatment; renamed constraint;
changed key membership; a metadata-only treatment change where all columns are
non-nullable; unknown treatment; missing nullability; and an incomplete after
inventory. The overlapping positive cases verify that the untouched key in the
other schema does not produce a finding. Labels include direction, schema,
table, constraint name, sorted participating columns, affected nullable columns,
and before and after source coordinates.

The Vitest replay requires the exact authored case IDs and uses one-to-one
multiset matching. An observation counts only when its full structural label
matches once, including the qualified table, constraint, direction, and columns.
It checks both source lists on each finding and static provenance. Deliberately
wrong schema, constraint, direction, membership, and duplicate labels are
rejected. The explicit overlapping cases are also replayed through
`compareUniqueNullTreatment` and checked for equivalent direction and key
columns.

On the six labeled positive or clean cases, the fixture records **precision
1.00** (2 true positives, 0 false positives) and **recall 1.00** (2 true
positives, 0 false negatives); clean-case false positives are **0**. The two
unknown cases and the incomplete case are reported outside that score. Unknown
treatment and absent nullability yield no definite transition. Incomplete
collection yields its separate inventory-incomplete diagnostic and is never
counted as a clean case.

These measurements cover only this small authored corpus and deterministic
helpers. They do not establish behavior for SQL extraction, actual database
state, or production migrations. The corpus does not set an agent floor or
change owner-approved floors or CI policy.
