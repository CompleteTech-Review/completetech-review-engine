# Retained index operator class corpus

`retained-index-operators-v1` evaluates
`compareMigrationIndexOperatorClasses` using caller-normalized observations; it
does not connect to PostgreSQL or infer catalog state from SQL. The cases are
synthetic and independently labeled in
`fixtures/evaluation/retained-index-operators-v1/corpus.json`.

An expected change matches an observed diagnostic only when the fully qualified
index identity (schema, table and index name), method, ordinary key column, and
both resolved operator class identities (schema and name) match. Matching is
one to one, so duplicate or extra findings count as false positives and missed
labels count as false negatives. Explicit versus default resolution is not
part of the identity when both resolve to the same schema and name. Key ordinal
is not part of matching: the comparator follows a stable column across
reordering. Included columns do not participate.

The clean denominator contains only cases with complete inventories and
unambiguous resolved keys. The corpus asserts the comparator's concrete
uncertainty diagnostics for an unresolved default, repeated ordinary columns,
and an incomplete inventory, then excludes those cases from precision, recall,
and clean-case false-positive scoring. Source attribution is checked on every
diagnostic, including uncertainty.

The Vitest evaluation currently measures exact precision `1.0`, recall `1.0`,
and zero false-positive clean cases across the authored clean cases. These are
small synthetic regression measurements, not an owner-approved DataGuard floor
or evidence of production prevalence. Limitations include the normalized-input
boundary, the absence of a live PostgreSQL catalog, and no validation of query
planner behavior, performance impact, or SQL parsing.
