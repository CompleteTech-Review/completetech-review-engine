# Offline probe gap inventory

`buildProbeGapInventory` turns a `validateProbeRequirementBatch` input into a
deterministic, read-only inventory of unsatisfied capability checks grouped by
exact target identity (`modelId`, `modelVersion`, `connectionId`, and
`connectionVersion`). It remains internal to `@ctr/model-registry` and is not
re-exported from the package entry point.

## Authoritative validation and status separation

The function calls the internal `evaluateProbeRequirementBatch` helper once so
the batch validation and gap grouping share a single Zod-parsed snapshot. It
returns the validation result unchanged under `validation` alongside `satisfied`.
That validation result remains the authoritative admission decision.

Only checks whose status is `missing` or `insufficient` appear in `targets`:

- `missing`: no unambiguous matching observation exists for the pinned target
  (absent observation, mismatched model or connection revision, missing field,
  or duplicate/conflicting receipts rejected by `validateProbeRequirementBatch`).
- `insufficient`: a unique matching observation exists, but the recorded value
  did not satisfy the requirement (for example, `structuredOutput.observed` is
  `false`, a tool call round trip did not complete with matching call IDs, or
  `acceptedContextTokens` is below the alias's requested minimum).

Each unsatisfied capability retains its requesting aliases. For `context` checks,
each request includes that alias's individual `requiredContextTokens` captured
from the same parsed snapshot used during validation, without re-reading the
caller's `requirements` input. An alias sharing the same target with a smaller
satisfied context limit is never reported as deficient.

Targets are sorted by `(modelId, modelVersion, connectionId, connectionVersion)`,
capabilities follow the canonical order (`structuredOutput`, `toolCalls`,
`context`), and requests are sorted by `alias` (then `requiredContextTokens`), so
reordered inputs produce the same gap inventory. All returned objects and arrays
are frozen.

## Input assumptions

This helper inherits the input contract and limits of
`validateProbeRequirementBatch`:

- `tenantId` is a UUID string supplied by trusted caller code to scope the
  batch; this module does not authenticate the caller or authorize tenant access.
- `requirements`, `snapshot`, and `observations` are each capped at 128 entries
  by the underlying Zod schema.
- Callers must pass the complete configuration requirements. An empty
  `requirements` list validates vacuously with `satisfied: true` and an empty
  `targets` array.
- Observations for unrelated model or connection revisions do not satisfy pinned
  routes and do not create entries in `targets`.
- Validation errors (schema failures, alias resolution errors, or model route
  mismatches) propagate directly without returning an inventory.

## Non-goals

- Does not schedule, trigger, or run live or synthetic probes.
- Does not modify routing, registry state, health, or admission outcomes.
- Does not combine partial or conflicting duplicate receipts.
- Does not expose prompts, tool payloads, response bodies, or credentials.
