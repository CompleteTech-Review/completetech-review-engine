# Required structured log consumer enum values

`compareLogConsumerRequiredEnum` compares complete, caller-normalized producer
contracts with independently pinned consumer equality filters. A producer field may
carry a finite, closed enum of unique primitive values matching its declared
`string`, `number` or `boolean` type. An omitted enum is an open domain. For a
retained event and field whose primitive type is unchanged, the helper reports when
a filter literal belonged to the earlier closed enum and no longer belongs to the
later closed enum. This establishes that the filter can no longer match the declared
producer domain while remaining type-compatible with the field. Additive and
reordered domains do not report a regression.

Each filter is associated with a consumer ID and schema version. Identical field
names in different events are distinct, and multiple consumers remain independent.
Diagnostics contain consumer, event and field identities only; they do not include
filter literals or log samples. Missing fields, changed types, a previously
unreachable literal, and an open domain do not produce this finding. The helper
does not parse query languages or infer delivery, runtime behavior or actual logs.

Inputs are validated before completeness is considered. Incomplete producer
inventories return one `inconclusive` diagnostic. Validation is bounded to 1,000
events and consumers, 10,000 fields, enum values and filters, and 20,000
diagnostics. Invalid or excessive input throws a generic error. Results carry a
`static_tool` evidence ceiling only; callers must bind snapshots and completeness
to their reviewed source. The comparator is internal and offline.
