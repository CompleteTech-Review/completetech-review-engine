# Migration view source convergence

`compareMigrationViewSourceConvergence` compares caller-normalized before and
after direct view projection inventories. It groups retained outputs that resolve
to the same ultimate table column after a migration, when at least two of those
outputs resolved to distinct table columns before. Each finding includes the
outputs in the converged group and two before/after paths that demonstrate the
new convergence.

Only explicitly declared `direct` projections are followed. Computed and
unresolved edges make the affected comparison inconclusive. Cycles, missing
edges, incomplete inventories, and configured traversal or diagnostic bounds
are reported conservatively. Retained output identity requires the same
schema, view, column name, ordinal, and type. Stable table identity uses exact
schema, table, and column names; display aliases do not affect identity.

The helper does not parse or evaluate SQL, inspect stored data, access a
database, or infer that duplicate values exist. Inputs and source coordinates
are caller supplied. Findings are deterministic and have a `static_tool`
evidence ceiling only for complete, conclusive inventories. This module is
internal and has no execution or public export integration.
