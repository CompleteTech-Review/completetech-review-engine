# Tier probe revision comparison

`compareTierProbeRevisions` compares a `before` and an `after` probe snapshot
for a single tenant and identical requested alias requirements. It stays
internal to `@ctr/model-registry` and is not re-exported from the package entry
point.

## Purpose and authoritative validation

The helper calls `buildProbeGapInventory` on both `before` and `after` inputs
directly so schema validation, alias resolution failures, model route mismatches,
duplicate-receipt rejection, and the existing batch admission decision propagate
unchanged.

After both inventories validate, the helper verifies that:

- `before.tenantId` equals `after.tenantId`.
- `before.requirements` and `after.requirements` match identically when compared
  independent of ordering (alias names, declared capabilities, required probe
  capabilities, and `requiredContextTokens`).

The returned `satisfied` field mirrors `after.satisfied`, and both `before` and
`after` gap inventories are returned unchanged for auditability.

## Exact-revision matching and transition classes

Every check is keyed by the full pinned identity:

`(modelId, modelVersion, connectionId, connectionVersion, alias, capability, requiredContextTokens)`

Because the exact target revision and per-alias context threshold are part of
the key:

- Two aliases sharing one target at different context thresholds are evaluated
  and reported separately.
- Changing a connection version or retargeting an alias never counts as a
  repaired capability (`nowVerified`).

Each entry receives one deterministic transition:

- `stillVerified`: `verified` in both snapshots.
- `nowVerified`: `missing` or `insufficient` before, `verified` after on the
  exact same target revision, alias, capability, and context threshold.
- `stillMissing`: `missing` in both snapshots.
- `newlyMissing`: `verified`, `insufficient`, or absent before; `missing` after
  (including conflicting duplicate receipts rejected as ambiguous).
- `stillInsufficient`: `insufficient` in both snapshots.
- `newlyInsufficient`: `verified`, `missing`, or absent before; `insufficient`
  after (for example, a tool-call round-trip failure or insufficient accepted
  context tokens).
- `removedOrRetargeted`: present on a pinned target before, absent on that exact
  target after. Never counted as `nowVerified`.
- `introducedVerified`: absent on a new target before, `verified` after (for
  example, after retargeting an alias or bumping a connection version). Never
  counted as `nowVerified`.

`unresolved` contains every entry whose `afterStatus` is `missing` or
`insufficient`. Entries are sorted canonically by target revision, alias,
capability order (`structuredOutput`, `toolCalls`, `context`), and
`requiredContextTokens`. All returned objects and arrays are frozen.

## Diagnostic output without raw probe content

Diagnostic entries expose only:

- exact target identity (`modelId`, `modelVersion`, `connectionId`,
  `connectionVersion`)
- `alias`
- `capability`
- optional `requiredContextTokens` threshold
- `beforeStatus`, `afterStatus`, and `transition`

Raw probe payloads, prompts, tool call IDs, result bodies, response text, and
credentials are never included in the comparison output.

## Non-goals

- Does not add an activation path or modify routing or registry state.
- Does not call vendors or schedule live or synthetic probes.
- Does not supply capability defaults or weaken validation rules.
