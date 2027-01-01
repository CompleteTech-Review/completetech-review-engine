# PipelineGuard history request binding

`readPipelineRunHistoryPages` captures owned values from its request before the
first `await`:

- `readPage` is read once and invoked with the original `request` receiver so
  later property replacement cannot swap the reader mid-pagination.
- `scope` (`repositoryId` and `headSha`) is copied into a frozen object and used
  for every page scope check and for the final `projectPipelineRunHistory` call.
- `workflowIds` is copied into a frozen array and passed to the final projection
  so in-place mutations or array replacements between pages cannot change the
  requested workflow selection.

Within `snapshotPage`, each page's `scope`, `records`, `nextCursor`, and
`complete` fields are read once into local constants before validation and
record copying. This ensures page validation, record snapshotting, and
continuation decisions observe the same values even when a page uses getters.

A non-object or array `scope` fails with `invalid_scope`, and a non-array
`workflowIds` fails with `invalid_input`, before the reader is invoked.
Mismatched pages continue to fail with `invalid_scope`. The 100-page budget,
500-record bound, old-head record exclusion and counting, and duplicate handling
are unchanged.

This adapter remains internal and offline. It performs no Actions requests, does
not change evidence levels, and is not exported from `@ctr/evidence`.
