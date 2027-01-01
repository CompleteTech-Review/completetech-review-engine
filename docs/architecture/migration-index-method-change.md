# Migration index access method comparison

`compareMigrationIndexMethodChange` compares caller-normalized index inventories
from two complete migration revisions. Each surviving index is identified by its
qualified `(schema, table, name)` identity. The caller supplies each side's
effective access method, ordered key columns, inventory completeness and the
migration source references for that revision. Source references are sorted and
validated independently for the before and after revisions.

The helper reports `index-method-changed` only when the same qualified index
identity has the same ordered key-column definition and both sides provide an
explicitly known method whose normalized values differ. Thus a retained index
can be reported when it switches from an ordered method such as `btree` to a
hash method, even when its name and keys remain unchanged. Identically named
indexes in different schemas are treated as separate identities. A matching
effective method, including a caller-resolved default that is unchanged, is
silent.

Unknown methods produce `index-method-inconclusive` with
`reason: 'unknown-method'`. If the ordered key definition changes, the result is
`key-definition-changed` and no method transition is asserted. Duplicate
qualified identities are ambiguous. Missing identity or key metadata is
inconclusive. An incomplete inventory produces
`index-method-inventory-incomplete` and suppresses all transition comparisons.
Every transition or inconclusive result carries the source references from both
revisions.

The caller must resolve dialect defaults and normalize method names and qualified
identities before invoking this helper. It does not parse SQL, infer defaults,
inspect query behavior or plans, or claim a performance regression. Results have
the `static_tool` evidence ceiling. The module is internal to `@ctr/evidence` and
does not change package exports.
