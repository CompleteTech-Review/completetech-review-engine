# Verified receipt diff breakdown

`projectReceiptDiffBreakdown` adds an offline breakdown of the approved plan to
the planning receipt data. It calls `projectPartialWriteReceipt` with the exact
binding, ordered plan and evidence, and only counts objects after every plan
entry has matching readback. Evidence for another draft, duplicate plan keys or
remote identities, missing readback, and mismatched approved per-kind totals
are rejected.

The returned rows cover issues, milestones, labels, sub-issue links and
blocked-by links. Each row separates create, update and reused (`no_op`) counts.
Column totals reconcile with the action totals used by the existing receipt
summary, and the sum of row totals reconciles with the verified object count.
Rendering uses fixed kind labels and counts only; it does not include object
keys, digests, IDs or bodies.

The existing posted comment format and package exports are unchanged. This is
an internal projection and renderer; it performs no GitHub operations and does
not authenticate approval or the source of readback evidence. The caller
remains responsible for those guarantees.

Run the focused test with:

```sh
pnpm --filter @ctr/planner exec vitest run test/receipt-diff-breakdown.test.ts --maxWorkers=1
```
