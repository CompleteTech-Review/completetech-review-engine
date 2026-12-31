# Structured log consumer enum combinations

`compareLogConsumerEnumCombinations` compares caller normalized producer
observations from two contract versions with explicit allowed pairs retained by
consumers. Each observation names a scope, event, and two fields. Its pair list
records only combinations the producer can emit; the comparator never derives a
Cartesian product from separate field enums. Field declarations are matched by
name, so reversing their order also reverses the pair values before comparison.

For each consumer, a pair emitted after the change and absent from the consumer's
allowed pairs produces `rejected-pair`. The state is `newly-incompatible` when
that pair was absent from the earlier producer observation, and
`existing-mismatch` when it was already emitted. Consumer pair sets can widen to
accept new producer pairs. Scope is part of the identity, so equal event names in
different scopes remain independent. Missing producer pair observations make the
result inconclusive; they are not treated as empty sets. Partial producer
inventories also produce an inconclusive result.

Input is bounded to 1,000 consumers, 10,000 observations per inventory, 100,000
pair rows per inventory and consumer set, and 20,000 diagnostics. Duplicate
observations or pairs, malformed values, and excess rows throw a generic
`invalid input` error. Results contain only normalized pair values and metadata,
never raw log entries. `static_tool` is the evidence ceiling: completeness,
consumer retention, and snapshot provenance remain caller responsibilities.
