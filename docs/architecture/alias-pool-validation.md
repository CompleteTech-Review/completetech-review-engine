# Alias and independent pool validation (Refs #336, #337)

`validateAliasPoolMapping` in
`packages/model-registry/src/alias-pool-validation.ts` composes
`validateModelAliases` and `validateIndependentPools` for an offline check of a
caller-supplied tier mapping.

## Behavior

1. Parses `tiers`, `requirements`, `snapshot`, and `vendorPairs` with strict
   schemas and rejects duplicate tier names.
2. Deduplicates `requirements` by alias and combines required capabilities into
   a single requirement per alias.
3. Ensures every `primary` and `fallback` alias referenced by `tiers` is
   included in the alias validation pass, even when omitted from
   `requirements`.
4. Rejects duplicate aliases in the trusted snapshot and inconsistent
   `modelIdentity` assignments for the same exact resolved `model` string before
   evaluating cross-tier independence.
5. Calls `validateModelAliases` with snapshot entries reduced to `alias`,
   `model`, and `capabilities`; `modelIdentity` and `providerFingerprint` are
   removed so actionable alias diagnostics (missing alias, missing capability)
   are retained.
6. Verifies the exact join between each resolved `{ alias, model }` pair and
   its snapshot entry before building tier pools.
7. Calls `validateIndependentPools` across all primaries and fallbacks for each
   tier and the required vendor-independent pairs.
8. Returns a deeply frozen summary without mutating caller inputs.

## Limits and open work

- This is a pure offline validator. It does not infer canonical model identities
  from alias or model names, resolve organization/repository/agent policy
  precedence, or activate models.
- It is not wired into `packages/model-registry/src/index.ts`, workflow
  activation, or any runtime/API/database boundary.
- Registry maintainers and the model-gateway owner still must supply canonical
  model identities, provider fingerprints, and effective tier mappings from #335
  and decide scope, precedence, and approval policy.
- Original spec sections 9, 10, and 26 remain unavailable for comparison.
