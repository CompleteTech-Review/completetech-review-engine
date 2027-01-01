# Migration sequence default removal

`analyzeMigrationSequenceDefaultRemoval` compares caller-normalized column default
dependencies against complete before and after sequence inventories. Sequence
identities use exact, case-sensitive `(schema, sequence)` pairs, and column
identities use exact `(schema, table, column)` triples. The helper is internal to
`@ctr/evidence` and performs no database access, SQL parsing or expression
evaluation.

Each default observation is `sequence` with a qualified sequence identity, `none`,
or `unknown`. A diagnostic is emitted only when a column has a base dependency
that resolves in the base inventory and a sequence dependency in the head
observations, while that head dependency has no matching head declaration. This
keeps removed defaults and unresolved base references out of the result. A
coordinated retarget to a declared head sequence is retained without a finding.

Explicit sequence renames are one-to-one and caller supplied. A head dependency
that still names the former identity is not considered dangling when that
identity has an explicit rename to the declared head identity. Renames are never
inferred. Findings identify the affected column and include the former sequence
declaration's source locations, alongside the supplied migration source context.

Inventories must be complete; incomplete inventories, duplicate identities,
duplicate observations, malformed identities, invalid source locations,
conflicting renames and oversized inputs throw. Inventories, observations and
rename lists are limited to 10,000 entries; identifiers are limited to 256
characters; each declaration has 1–100 unique source locations. Source paths are
relative, at most 512 characters, and lines are positive safe integers. Results
sort by column identity and sources sort by path and line. Inputs are not mutated.

Callers establish normalization, inventory completeness, dependency accuracy,
rename accuracy and source relevance. Provenance reports `static_tool`; it does
not establish that an external tool ran. The helper does not infer dependencies
from SQL text and is not connected to live integrations.
