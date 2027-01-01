# Incremental rename corpus v1

`fixtures/evaluation/incremental-renames-v1/corpus.json` records complete synthetic
multi-file diffs for the pinned incremental workflow preset. Cases cover a rename
whose old and new paths select distinct specialists, several renames handled by one
specialist, and multiple renames with independent specialist and finding selections.
Each case lists expected specialists and open findings separately from the input
scopes and finding inventory.

The review test runs each case through `runIncrementalWorkflowSmoke`. It checks that
each selected specialist runs once, that unrelated specialists are skipped, and that
every open finding is verified at the new head regardless of whether its path overlaps
the diff. Closed findings are excluded. Invalid rename paths and stale specialist or
verification responses fail the review node and prevent the finish node.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/review exec vitest run test/incremental-rename-corpus.test.ts --maxWorkers=1
```

This corpus exercises deterministic planning and handler identity checks offline. It
does not establish cross-path fingerprint equivalence, alter finding history policy,
or measure behavior against live GitHub data.
