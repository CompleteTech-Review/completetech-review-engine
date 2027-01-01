# Planner rewrite and receipt accounting lifecycle

`packages/planner/test/planner-rewrite-receipt-lifecycle.test.ts` closes the
offline test gap between `receipt-accounting-replay.test.ts` (which supplies
draft identities manually) and `rewrite-accounting-history.test.ts` (which
supplies terminal attestations directly).

## What the suite exercises

The suite builds real synthetic `OwnedDraftVersion` records using
`assembleDraftRegister`, `parsePreviewText`, `parsePlannerCommand` and
`reviseDraftFromAnswer`:

1. **v1 (initial draft):** no answer identity (`answerRef: null`,
   `answerFingerprint: null`), never treated as a chargeable rewrite.
2. **v2 (chargeable rewrite):** created from `/answer 1 add CSV export` and
   explicitly attested in `chargeableRewrites`. A duplicate delivery of
   `answer-1` is replayed against v2 and converges without adding a version.
3. **v3 (trailing uncharged edit):** created from `/answer 2 clarify help text`
   and committed in `versions`, but intentionally omitted from
   `chargeableRewrites`.

It then connects:

- **Opening quote:** `calculatePlanningQuote(30)` and
  `renderPlanningSessionStartComment(30)` produce the 2-unit quote shown before
  the session starts, matching `adaptRewriteAccountingHistory(...).quote`.
- **Receipt projection:** `projectPartialWriteReceipt` runs against a binding
  derived from the owned draft's `sessionKey`, `version`, and `hash` digest,
  with `renderVerifiedReceiptComment` acting as the fixture's verification gate.
- **Partial readback:** with only `issue:setup` read back and `label:ready`
  remaining, no terminal record is emitted and `adaptRewriteAccountingHistory`
  returns only the base reservation (2 units) plus the attested rewrite reserve
  (1 unit).
- **Stale evidence:** a verified receipt for v2 is rejected against the current
  v3 history (`/latest draft/u`), evidence bound to v2's digest fails
  projection against v3's binding (`binding mismatch`), and a mismatched object
  digest fails verification before touching the comment sink.
- **Complete readback and replay:** matching readback for v3 settles `2 + 1 = 3`
  units (ignoring the trailing uncharged edit v3). Replaying the same evidence
  and duplicating the chargeable rewrite attestation produces identical keys,
  kinds and totals.
- **Abandonment branch:** `{ kind: 'abandoned', scope }` releases all 3 reserved
  units under the exact same terminal key as settlement, and replays identically.

## Fixture assumptions

- **Explicit scope mapping:** `fixtureScopeMap` maps `repo:acme/project` and
  `session-42` to `tenant-9` / `repo-42` / `session-42`. This is offline test
  data, not a production authentication or identity bridge.
- **Chargeability attestation:** only the caller's explicit
  `chargeableRewrites` list marks v2 chargeable. Neither a committed preview nor
  a trailing revision implies chargeability.
- **Synthetic receipt gate:** `renderVerifiedReceiptComment` stands in for an
  authenticated verifier in this fixture. All objects, IDs, digests and URLs are
  in memory.

## ADR 0006 limits

Under [ADR 0006](../adr/0006-tech-writer-pricing.md), the planning-unit quote
formula and initial interview-length bands are accepted as a delegated
engineering decision for E14 implementation only:

- This suite does not activate live billing, publish commercial price schedules,
  or constitute legal or commercial terms approval.
- Measured session economics and pre-GA commercial/legal sign-off remain open
  owner decisions.
- No durable writes, ledger transactions, uniqueness enforcement, concurrency
  serialization or real GitHub readback/posting occur here. Those remain outside
  these pure offline functions.

Run the focused test with:

```sh
pnpm --filter @ctr/planner exec vitest run test/planner-rewrite-receipt-lifecycle.test.ts --maxWorkers=1
```
