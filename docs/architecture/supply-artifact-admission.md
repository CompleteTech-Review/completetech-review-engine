# SupplyShield artifact admission

`packages/review/src/supply-artifact-admission.ts` correlates normalized CI
observations with independently authorized artifact bindings before callers pass
the resulting snapshot to `evaluateSupplyShieldCi`. Bindings and observations
must match installation, repository ID and name, head SHA, artifact digest, and
finding ID. A digest may have bindings for multiple findings; correlation uses
the digest and finding together and never selects an arbitrary first match.

Malformed, oversized, incomplete, out of scope, unlinked, or ambiguously
duplicated input leaves availability unknown. A complete empty observation list
means no evidence is available. Results are sorted to stay stable when input
order changes. Inputs and produced evidence are bounded at 10,000 records.

The module trusts that bindings were authorized and observations normalized by
the caller. It does not verify signatures, collect or run scans, prove producer
identity or execution provenance, or make a trust decision. Fixture replay is
synthetic correlation evidence only; live integrations and public package
exports remain unchanged.

Focused verification command:

```bash
pnpm --filter @ctr/review exec vitest run test/supply-artifact-admission.test.ts
```
