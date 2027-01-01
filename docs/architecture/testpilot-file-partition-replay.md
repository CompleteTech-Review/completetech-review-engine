# TestPilot file partition replay

`testpilot-file-partition-replay.test.ts` compares one joint coverage projection
of a multi-file diff with projections of each disjoint file slice of that same
diff. Every projection receives the same caller supplied expected shard inventory
and the same per-test shard bytes. The LCOV and Cobertura reports are normalized
through the production coverage path; the replay does not change normalization or
run tests against customer code.

The case has matching `shared.ts` basenames in separate directories, matching
line numbers in both files, an empty changed range, and a report that contains
only an unchanged file. One expected shard is absent. Explicit assertions cover
the whole-diff joint ranges, complete and partial contributor execution
identities, uncovered and uninstrumented ranges, the missing shard, and the
empty-file result. The test then checks that each sliced file result equals its
corresponding whole-diff result and that changed, complete-covered, partial-only,
uncovered, and uninstrumented line totals add back to the whole projection.

Expected, received, and missing shard counts describe the global inventory, so
they are repeated in every slice and must be counted once, not summed across
slices. Reversing changed-file and report order must leave the whole result
unchanged; reversed slices must correspond to the reversed whole file list.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/testpilot-file-partition-replay.test.ts
```

This offline test demonstrates deterministic projection and partition
reconciliation only. It does not authenticate the supplied inventory or
execution identities, establish that reports are complete, verify a Git head,
or integrate the projection into TestPilot's live runtime.
