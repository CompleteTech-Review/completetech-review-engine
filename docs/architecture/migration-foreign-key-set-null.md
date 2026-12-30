# Migration foreign key SET NULL compatibility

`compareMigrationForeignKeySetNull` compares complete, caller-normalized before and
after inventories. A retained constraint is matched by exact schema, table and
constraint name; its ordered referencing columns and referenced schema, table and
ordered columns must remain the same. Same-named tables in different schemas are
independent. Additions, removals and binding changes do not produce compatibility
findings (a binding change for a retained identity is rejected).

For both `ON DELETE` and `ON UPDATE`, `SET NULL` affects every referencing column by
default. A caller may supply `onDeleteColumns` or `onUpdateColumns` for dialects that
support an explicit affected-column list. A newly non-nullable affected column emits
`potential-set-null-conflict` when the prior retained constraint and column state had
no such conflict. This includes a new SET NULL action and tighter nullability while
the action remains SET NULL. Existing conflicts are not repeated. Nullable affected
columns and required columns outside an explicit subset do not conflict.

Missing or explicitly unknown nullability on an affected after-column produces
`set-null-nullability-unknown`, keeping unresolved evidence distinct from a known
potential conflict. These findings describe a schema-level possibility that a
referential action cannot assign NULL. They do not establish that a row exists,
that the action ran, or that a data failure was observed.

Inputs are bounded to 10,000 foreign keys and columns per inventory, 64 columns per
foreign key, 100 unique source references and 10,000 diagnostics. Identifiers are
limited to 256 characters and source paths to 512. Duplicate identities, malformed
actions or subsets, unresolved referencing columns, incomplete inventories and
retargeted retained constraints are rejected. Results and sources have deterministic
ordering, and inputs are not mutated. The comparator is package-local and performs
no SQL parsing, migration execution or I/O.

Callers must establish normalization, completeness, source relevance and the
accuracy of nullability and action metadata. The result's `static_tool` maximum
evidence level does not establish tool execution or actual migration behavior.
Validation state, removals and observed data outcomes are outside this comparison.
