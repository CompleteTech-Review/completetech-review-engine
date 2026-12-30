# Planner partial status preview

`projectPlannerPartialStatus` is an internal, offline projection over a receipt
binding, approved ordered diff and receipt evidence. It reuses
`projectPartialWriteReceipt`, so verified creation, update and no-op totals come
from the same binding and readback rules as receipt accounting. A complete plan
is rejected because it has no partial status.

The preview separates verified creations, updates and unchanged objects from a
mutation awaiting reconciliation and entries not yet started. It labels objects
by kind and their ordinal in the plan; raw object keys are never copied into the
comment. Each section displays at most eight object labels and reports its exact
total when truncated. The next unresolved label says either `awaiting
reconciliation` or `not started`, so an ambiguous create is never described as
another create to perform.

This is a bounded local comment projection only. It does not execute retries,
authenticate observations or transport a comment. A resumed matching readback
moves the pending object into the verified prefix through the existing receipt
projection. The caller remains responsible for current approved binding and
evidence provenance.
