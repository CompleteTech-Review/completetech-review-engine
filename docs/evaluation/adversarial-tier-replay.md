# Adversarial tier replay

Offline replay test linking versioned tier mapping readback (`validateTierReadback`) with the adversarial workflow smoke runner (`runAdversarialWorkflowSmoke`). It provides offline evidence related to CTR-E06-F10 (#58) and CTR-E13-F04 (#99) without selecting any production pool or calling a live model provider.

## Scope

- Test file: `packages/model-registry/test/adversarial-tier-replay.test.ts`
- Smoke runner export: `runAdversarialWorkflowSmoke` exported from `packages/review/src/index.ts` (barrel exposes only the existing smoke runner for this test; no additional types or helpers are exported)
- Fixture workflow: `docs/examples/workflow-adversarial-v1.json` pinned by key, version and SHA-256 content digest
- Vendor-pair policy: explicit fixture pairs separating `(primary, challenger)`, `(primary, arbiter)` and `(challenger, arbiter)`
- Mapping store: local in-memory `TierMappingReadStore` returning versioned synthetic pool mappings

## Scenarios covered

| Scenario                                                                 | Expected result                                                                                                                                    |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Three independently pinned roles (`primary`, `challenger`, `arbiter`)    | Readback succeeds, snapshot stays detached after store/inventory mutation, all three roles run and produce `outcome: 'veto'` with no `publication` |
| Challenger alias of primary under a different route and provider         | Rejected with `Invalid independent tier pools`; zero handlers called; no arbitration result                                                        |
| Same `providerFingerprint` for any required vendor-separated role pair   | Rejected with `Invalid independent tier pools`; zero handlers called; no arbitration result                                                        |
| Missing pinned member in inventory or missing mapping pin in local store | Rejected with `Invalid tier mapping readback`; zero handlers called; no arbitration result                                                         |
| Invalid fallback candidate (shared vendor, shared identity, or missing)  | Rejected before invoking any reviewer; zero handlers called; no arbitration result                                                                 |
| Pool version drift during readback                                       | Rejected with `Invalid tier mapping readback`; zero handlers called; no arbitration result                                                         |

Existing dual and triple preset tests are unchanged.

## Running

```sh
pnpm --filter @ctr/review build
pnpm --filter @ctr/model-registry exec vitest run --maxWorkers=1 test/adversarial-tier-replay.test.ts
```

## Limits and open work

- Uses a synthetic local mapping store, fixed fixture inventory and the offline smoke runner; it does not connect to PostgreSQL, Temporal, S3 or live model gateways.
- Does not choose or activate any production model pool.
- Owner decisions and live/integration evidence for tier mapping, alias rejection, independent vendor selection and remaining §14 presets remain open under #58 and #99.
