# Receipt and planning unit accounting replay

This synthetic test composes the partial receipt projection,
`renderVerifiedReceiptComment` and `decidePlanningUnitAccounting`. It starts with
an approved issue and label plan, a complete inventory containing the existing
label, and a receipt binding for repository `repo:acme/project`, session
`session-17`, version `4` and digest `draft-digest-v4`. The diff therefore creates
the issue and updates the label. Each object needs matching readback evidence
before the comment renderer accepts the receipt.

The test-local identity adapter explicitly maps the receipt repository to
accounting repository `repo-42`, the receipt session to accounting session
`session-17`, and receipt version `4` to committed draft `draft-v4`. The tenant
identity `tenant-9` is supplied by the fixture. The receipt digest participates in
the synthetic receipt ID; it does not stand in for the accounting draft version.
These mappings are test data, not a production authentication or identity bridge.

With only the issue read back, the projection reports the label as remaining and
the adapter supplies no terminal record, so accounting returns only the base
reservation. Complete matching readback passes the renderer, and the test adapter
then supplies a verified receipt for the mapped latest draft. Accounting produces
one settlement intent for the quote and distinct committed rewrites. Duplicate
rewrite delivery is ignored, and replay returns identical keys. A stale draft is
rejected. Abandonment returns a release for the same reserved total under the
same terminal key. The fake posting sink is called only after the verified
renderer returns; mismatched readback throws before the sink receives a comment.

All objects, IDs, URLs and accounting records are in memory. The test does not
post comments, write a ledger, authorize billing or change prices. Durable
reservation coordination, trusted identity mappings, live workflow integration
and real GitHub readback/posting remain outside this offline fixture.

Run the focused test with:

```sh
pnpm --filter @ctr/planner exec vitest run test/receipt-accounting-replay.test.ts --maxWorkers=1
```
