# Project field conflict recovery

`packages/planner/test/project-field-conflict-recovery.test.ts` exercises a complete
offline proposal cycle using paginated synthetic Project snapshots. The initial
snapshot contains a text field named `Specialists` where the approved proposal
expects `multi_select`. The planner reports that incompatible type as a conflict,
leaves specialist resolution unresolved, and proposes no duplicate field, option
addition, or destructive repair. Other missing fields, options, and default views
are applied to an in-memory fixture; a differently paginated read confirms the
conflict remains unresolved and the additions have converged.

A later, independent synthetic snapshot represents a corrected `Specialists`
field with fresh field and option IDs. The planner resolves the requested
specialists using only those newly observed IDs. The scenario also confirms the
Release value readback still matches its M4 milestone, all six default views are
present, an existing customized view and its settings remain intact, and unrelated
options and field settings survive. A final proposal has no operations.

The corrected snapshot is test input, not a customer action or claim that a
conflict was resolved in a live Project. The test does not authorize, perform, or
verify GitHub writes, establish the owner's intended schema, or prove remote
concurrency and readback behavior. Customer conflict resolution and any live
integration remain with the owner and the future authorized write workflow.
