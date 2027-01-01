# Scoped tier partial rollover

`packages/model-registry/test/scoped-tier-partial-rollover.test.ts` replays two
independently pinned deep and verifier mapping revisions through
`validateTierReadback` with an in-memory mapping store. The deep pin is an agent
override and the verifier pin explicitly inherits from the organization. A second
agent has its own valid deep and verifier mappings, so that sibling cannot make a
bad target group appear valid.

Both complete configurations pass. In the canonical identity case, fallback
aliases in each new mapping resolve to the old fallback identity in the other tier.
In the vendor case, each new fallback shares a provider fingerprint with the old
fallback in the other tier, under the required deep/verifier vendor pair. New deep
and verifier mappings are mutually independent in both cases. Installing either
mapping first creates one of the two invalid intermediate combinations; readback
rejects each combination. Reading the retained old pins again returns the original
ordered members.

The test supplies mapping ownership and model identity/provider data as independent
in-memory inputs. It documents the readback behavior without selecting rollout
policy, writing registry records, establishing durable audit history, or exercising
live activation or providers.

Run from the repository root:

```bash
pnpm --filter @ctr/model-registry exec vitest run --maxWorkers=1 test/scoped-tier-partial-rollover.test.ts
```
