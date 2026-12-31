# Offline probe gap revision delta

`buildProbeGapRevisionDelta` compares two same-tenant synthetic probe batches
via `buildProbeGapInventory` so capability validation regressions become visible
when an alias changes model or connection revision. It remains internal to
`@ctr/model-registry` and is not re-exported from the package entry point.

## Authoritative validation and tenant scoping

Both `baseline` and `candidate` are evaluated directly with
`buildProbeGapInventory`. Their returned inventories (including `satisfied`,
`validation`, and grouped `targets`) are preserved unchanged in the result.

After validating both sides, the helper requires exact equality between
`baseline.tenantId` and `candidate.tenantId` and throws a `TypeError` on
mismatch. Schema, alias resolution, and route mismatch errors propagate
directly from `buildProbeGapInventory`.

## Matching and classification

Checks are matched by `(alias, capability)` rather than by target alone, so two
aliases sharing a target with different `requiredContextTokens` are tracked
independently. Each entry carries both sides' exact target revision (`modelId`,
`modelVersion`, `connectionId`, `connectionVersion`), authoritative check status
(`verified`, `missing`, or `insufficient`), and `requiredContextTokens` (for
`context` checks).

Each `(alias, capability)` pair is assigned one mutually exclusive `change`:

- `regressed`: `verified` in baseline, `missing` or `insufficient` in candidate
  (for example, a stale observation after rollover, conflicting duplicate
  receipts, or an insufficient measurement on the new revision).
- `recovered`: `missing` or `insufficient` in baseline, `verified` in candidate.
- `persistentGap`: `missing` or `insufficient` in both batches (exact statuses
  remain visible on each side).
- `verified`: `verified` in both batches.
- `requirementAdded`: requested only in candidate (new capability or new alias);
  its candidate status is preserved without counting as `recovered`.
- `requirementRemoved`: requested only in baseline (dropped capability or
  removed alias); never credited as `recovered` or a successful probe.

Orthogonal flags mark `targetChanged` (when any field of the exact target
revision differs between baseline and candidate) and `contextLimitChanged` (when
a `context` requirement's token limit differs between both batches).

Entries are sorted by `alias` and canonical capability order
(`structuredOutput`, `toolCalls`, `context`), so shuffled requirements,
snapshots, or observations yield identical `entries` and `summary`. All
returned objects and arrays are frozen, and caller inputs are not mutated.

## Non-goals

- Does not schedule, trigger, or run live or synthetic probes.
- Does not change activation policy, routing, registry state, or health.
- Does not pool conflicting duplicate receipts.
- Does not authenticate callers or authorize tenant access.
