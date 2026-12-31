# Inline history across deliberate review updates

`inline-update-history.test.ts` combines the pure retry planner, confirmed receipt
projection, and dry-run review publisher for one existing review. The original write
has one confirmed inline finding. A deliberate body update uses a different write
key and targets that same review ID, with a distinct candidate finding.

The test exercises pending reconciliation, a Retry-After delay and eligible update,
confirmed acceptance, and completed replay under the update key. The dry-run payload
has no writes. Confirming the updated review body alone does not add the candidate
fingerprint to history: only a separate confirmed inline receipt does. With that
receipt, a later head suppresses both confirmed fingerprints while leaving a new
finding eligible inline. An ambiguous receipt batch blocks projection, and acceptance
for a different review ID is rejected.

Run the focused local test with:

```bash
pnpm --filter @ctr/review test test/inline-update-history.test.ts
```

This is synthetic offline evidence for helper behavior and key/review binding. It does
not authenticate receipt sources, prove history completeness, contact GitHub, or
establish live publication or concurrency guarantees; the caller remains responsible
for those boundaries.
