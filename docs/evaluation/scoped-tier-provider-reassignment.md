# Scoped tier provider reassignment verification

`packages/model-registry/test/scoped-tier-provider-reassignment.test.ts` checks how
`validateTierReadback` (from `packages/model-registry/src/tier-scope-readback.ts`) reacts
when an updated trusted model inventory changes `providerFingerprint` values for already
pinned tier mappings. Model IDs, model versions, mapping IDs, mapping versions, pool IDs,
pool versions, `sourceScope` values, and in-memory store rows stay fixed across both
inventories so a membership diff alone cannot explain any failure.

## What is verified

- **Baseline passes**: `override-agent` (agent-level `deep` override plus inherited
  repository `verifier` pool), `inherited-fallback-agent` (inherited repository `deep`
  and `verifier` pools with a fallback member), and `sibling-agent` (agent-level `deep`
  plus inherited organization `verifier`) pass on the original inventory and return
  frozen snapshots.
- **Primary reassignment collision**: changing only `verifier-repo-alias@2` from
  `providerB` to `providerA` fails with `Invalid independent tier pools` when
  `deep`/`verifier` independence is required. Running the same reassigned inventory with
  `vendorPairs: []` succeeds with identical membership, showing the failure is caused by
  the independence requirement.
- **Fallback-only collision**: keeping primaries on `providerA` and `providerB` while
  reassigning only `verifier-fallback-alias@1` from `providerC` to `providerA` fails with
  `Invalid independent tier pools`.
- **Unchanged sibling isolation**: validating `sibling-agent` alone against the same
  updated inventory still succeeds with `providerA` and `providerD`.
- **Missing identity rejection**: removing a pinned model entry from the updated inventory
  rejects with `Invalid tier mapping readback`. Setting an entry's `modelIdentity` to `''`
  rejects with `Invalid tier mapping readback` before any store read occurs.
- **Second tenant isolation**: `tenant-2` reuses identical local `organizationId`,
  `repositoryId`, `agentId`, mapping IDs/versions, pool IDs/versions, and model
  IDs/versions. It still succeeds on its own authorized inventory while `tenant-1` fails,
  and passing `tenant-1` ownership for a `tenant-2` read rejects before querying the
  store.
- **Immutability and reread**: after every failing updated-inventory read, rereading the
  original inventory still succeeds and the in-memory store snapshot matches its initial
  state.

## Fixture assumptions and limits

- All store data, ownership entries, model identities, and SHA-256 provider fingerprints
  are synthetic offline fixtures. No providers are contacted and no vendor equivalence is
  defined or inferred.
- Historical pins in the store are never rewritten or migrated.
- `validateTierReadback` trusts the caller-supplied `ownership` and `inventory` maps. It
  does not authenticate tenants, prove that an inventory snapshot is authoritative, or
  prevent concurrent changes in a live database.

## Local command

```bash
pnpm --filter @ctr/model-registry exec vitest run --maxWorkers=1 test/scoped-tier-provider-reassignment.test.ts
```
