# Marketplace interleaved replay

Run the focused local test from the repository root:

```bash
pnpm --filter @ctr/worker exec vitest run test/marketplace-interleaved-replay.test.ts --maxWorkers=1
```

`apps/worker/test/marketplace-interleaved-replay.test.ts` drives synthetic,
already-normalized Marketplace observations through
`projectMarketplaceEntitlementChange` for two subscriptions that share the same
plan mapping. After each interleaved batch, independent local and Marketplace
snapshots are compared through `marketplaceDriftReport` using paginated local
readers. The sequence covers `purchased`, `pending_change`,
`pending_change_cancelled`, `changed`, and a replay of an earlier delivery after
its schedule was cancelled. It checks that pending changes and unrelated current
entitlements remain subscription-specific.

The final reports add a duplicate ownership claim for one subscription on a
different page and a plan mismatch for the other. Across several page sizes,
the ownership conflict loses tenant and billing account attribution and cannot
quarantine; the separate plan mismatch remains scoped and actionable. This
establishes behavior of the pure projection and offline drift report with
synthetic normalized data and complete local readers. It does not establish
Marketplace scheduling, paid-account behavior, real payload normalization,
signature verification, or actual quarantine and alert execution.
