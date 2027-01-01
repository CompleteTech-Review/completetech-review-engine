# Project view readback snapshots

`readProjectInventory` snapshots each view's settings at page receipt so a
source that reuses nested objects cannot change an earlier observation during
later pagination or a second read. The snapshot accepts only bounded JSON with
the preservation verifier's depth, node, byte, and string expectations. Object
key order is normalized; array order is retained. Missing, unsupported, or
oversized settings remain unverified by `verifyDefaultViewPreservation`.

The verifier compares the independent before and after inventories by view ID,
preserves customized existing views, and can confirm an added proposed default
view. Its discrepancies contain view identities and kinds only, never raw
settings. Cancellation and pagination bindings continue to be enforced by the
inventory reader. This remains an offline readback check and performs no
Project edits or default layout changes.

Focused verification:

```bash
pnpm --filter @ctr/planner exec vitest run test/project-view-readback-snapshots.test.ts test/project-inventory-reader.test.ts test/default-view-preservation.test.ts --maxWorkers=1
```
