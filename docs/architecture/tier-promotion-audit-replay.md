# Tier promotion audit replay

The offline suite in
`packages/model-registry/test/tier-promotion-audit-replay.test.ts` exercises a
coordinated change of the `deep` and `verifier` primaries across three pinned
mapping versions (`v1`, `v2`, and `v3`) using a local, read-only versioned store
and the existing `validateTierReadback`, `validateIndependentPools`, and
`projectTierReadbackAuditDiff` helpers.

## Scenario

All three snapshots include the five role mappings (`router`, `standard`,
`deep`, `verifier`, and `remediation`) with explicit `(id, version)` and
`(poolId, poolVersion)` pins and `vendorPairs: [{ first: 'deep', second: 'verifier' }]`:

- **v1 (`poolVersion: 10`)**: `deep` holds `deep-alpha@1` (vendor A) followed by
  `deep-gamma@1`, `deep-delta@1`, and `deep-epsilon@1` (vendor C); `verifier`
  holds `verifier-beta@1` and `verifier-beta-fb@1` (vendor B).
- **v2 (`poolVersion: 20`)**: `deep` promotes `deep-gamma@1` to primary,
  displaces `deep-alpha@1` out of the pool, and reorders the remaining fallbacks
  (`deep-epsilon@1`, `deep-delta@1`). `verifier` and the other tiers advance
  their pins without membership changes (`revisionOnly: true`).
- **v3 (`poolVersion: 30`)**: `deep` is revision-only from `v2`; `verifier`
  adopts the displaced `deep-alpha@1` (vendor A) as its new primary and demotes
  `verifier-beta@1` (vendor B) to fallback. Because `deep` now contains only
  vendor C while `verifier` contains vendors A and B, both pools remain
  independent.

## Verified assertions and negative cases

- Each valid snapshot passes both `validateTierReadback` and direct
  `validateIndependentPools` checks.
- The `v1 -> v2`, `v2 -> v3`, and `v1 -> v3` audit diffs record exact primary
  changes, fallback additions/removals (including promoted/demoted members),
  `orderChanged` among fallbacks that remain fallbacks on both sides, and
  `revisionOnly` flags. Provider fingerprints do not appear in the diff output,
  and reordered input tier arrays produce identical diffs.
- After rolling through `v2` and `v3`, re-reading `v1` from the local store
  reproduces the exact original snapshot. Every store call is a read-only
  `getTierMapping` lookup for an explicit `(tenant, { id, version })` pin.
- A mixed revision combining `deep@v1` and `verifier@v3` fails independence
  validation. The suite also rejects different aliases
  (`verifier-alpha-alias@1` and `verifier-alpha-alt-vendor@1`) resolving to the
  same canonical `identity:alpha`, even with a different provider fingerprint.
- A separate same-vendor conflict using distinct canonical identities
  (`identity:alpha` in `deep` and `identity:alpha-sibling` in `verifier`, both
  on vendor A) is rejected when the `deep`/`verifier` vendor pair is required.

## Scope and limits

This suite is strictly offline and uses synthetic inventory and an in-memory
read-only store. It performs no registry writes, no database or Temporal calls,
and no provider calls. It does not prove production registry approval, persisted
audit storage, live provider identity/fingerprint fidelity, or runtime routing
and activation. Registry maintainers must still supply approved model records
and canonical identities for deployed environments.
