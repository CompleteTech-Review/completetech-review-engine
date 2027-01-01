# Migration table column order contract

`compareMigrationColumnOrderContract` compares caller-normalized complete table
projections by exact, case-sensitive `(schema, table)` identity. It considers
visible columns ordered by their positive ordinal and checks retained columns
against caller-identified positional `read` or `write` consumers. A diagnostic
includes the column name and its previous and current ordinals, the consumer kind,
and normalized source references. Named-only consumers do not create positional
contracts. Hidden columns do not participate in the visible order.

Only retained columns whose previous ordinal is within the consumer's declared
width are checked. A leading insertion or an interior removal can therefore flag
shifted slots, while an appended column beyond the width is harmless. Added or
removed columns alone are not reported. Inputs and work are bounded, diagnostics
and source references are deterministic, and the helper does not mutate inputs.
Duplicate table identities, column names, or ordinals and malformed facts are
rejected. Incomplete inventories, table projections, or consumer inventories
produce `status: incomplete` with an `incomplete-input` diagnostic, keeping
missing facts distinct from a clean comparison.

This helper is internal to `@ctr/evidence` and offline. It accepts no SQL text,
parses no SQL, performs no I/O, and does not compare views. The caller establishes
normalization, completeness, accurate consumer widths and source binding. A
`static_tool` evidence ceiling describes the helper's possible evidence level; it
does not assert that an external tool or runtime check ran.
