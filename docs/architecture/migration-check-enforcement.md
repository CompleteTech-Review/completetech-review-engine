# Migration CHECK enforcement comparison

`compareMigrationCheckEnforcement` compares caller-normalized inventories by
schema, table and constraint name. Each record carries a stable opaque expression
identity, explicit enforcement of new writes, and a separate validation status for
existing rows. Validation status is retained as inventory context but does not
affect enforcement observations.

An observation is emitted only when both inventories are complete, the constraint
exists on both sides, the expression identity is unchanged, and explicit
enforcement changes from `enabled` to `disabled`. Missing enforcement metadata,
expression changes, additions, removals, restoration to enabled and incomplete
inventories produce no transition observation. Duplicate qualified identities are
rejected. Inputs and outputs are bounded, source locations are validated and
sorted, and observations have a structural version and `static_tool` provenance
ceiling.

The helper does not parse SQL, infer dialect defaults, execute migrations or
replace existing CHECK constraint addition, removal or expression comparison.
Callers are responsible for complete inventories and stable expression identity.
