# Scoped tier capability diagnostics

`diagnoseScopedTierCapabilities(input, store)` checks a single resolved assignment
offline. The caller supplies three independent inputs.

- `assignment` is the [scoped readback request](tier-scope-readback.md) with
  explicit source scopes, ownership, model inventory and required vendor pairs.
- `requirementsByAgent` maps each assigned agent ID to one requirement per
  assigned tier. An empty capability list explicitly requests alias checks only.
  Missing, extra or duplicate tier requirements and missing or extra agents
  fail before the first store read.
- `aliases` maps `tierInventoryKey(modelId, modelVersion)` to trusted alias,
  canonical identity, provider fingerprint and capability data.

The adapter snapshots these inputs before calling scoped `validateTierReadback`.
That validator checks ownership across all groups before reading any mapping
and enforces voting independence within each group. If two agents share a
mapping or pool revision, its contents must agree across reads, including
member order.

The adapter passes each complete group separately to
[`diagnosePinnedTierCapabilities`](tier-validation-diagnostics.md), which uses
[the pinned validator](pinned-tier-capabilities.md) for the final decision.
For example, a writer can inherit an organization `deep` pin requiring streaming
while a reader uses an explicit repository override requiring structured output.
If they share a fallback that supports only streaming, only the reader gets a
`missing-capability` diagnostic for that fallback.

## Results

Success returns the entire frozen scoped readback. A failure returns
`valid: false` and `validationError: 'validation-failed'` without a partial
readback or raw exception. Check `valid` even when the diagnostic list is empty.
Identity or fingerprint mismatches, failed reads and independence violations
can all reject the assignment without a missing alias or capability.

Each gap names the agent, tier, source scope, mapping and pool revisions, exact
model revision and position. The primary has no fallback index. The first
fallback has `fallbackIndex: 1`. Missing aliases identify the exact model key
that needs an alias. Missing capabilities name each unsupported flag. Gaps
follow assignment and member order.

## Offline limits

Registry maintainers must supply current, approved tenant data and canonical
identities. The model gateway owner must establish inheritance policy and the
effective requirements. This internal check neither chooses precedence nor
proves that the caller supplied every intended agent or the latest records.
It makes no provider calls and does not authorize, activate or audit changes.
Production integration still needs authorization, revalidation against current
state and durable audit recording in the same transaction.
