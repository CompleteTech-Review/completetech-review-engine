# Tier probe coverage

`evaluateTierProbeCoverage` is an internal, pure offline helper in
`@ctr/model-registry` (`packages/model-registry/src/tier-probe-coverage.ts`). It
joins a validated `TierReadbackSnapshot` to independently supplied exact
connection bindings and synthetic probe observations so that a capable primary
model cannot mask a fallback without verified probe evidence.

## Input contract

- `readback`: a `TierReadbackSnapshot` following the pinned tier readback
  conventions (1 to 128 unique tiers, each with 1 to 128 unique versioned
  members in readback order: index `0` is `primary`, later entries are
  `fallback`).
- `bindings`: a `ReadonlyMap<string, TierProbeConnectionBinding>` keyed by
  `tierInventoryKey(modelId, modelVersion)`. Every member in every tier must
  have an exact binding supplying:
  - `modelIdentity` (must match `member.modelIdentity` from readback),
  - `providerFingerprint` (must match `member.providerFingerprint` from
    readback),
  - `connectionId` (exact connection identifier), and
  - `connectionVersion` (positive safe integer).
- `requirements`: one `TierProbeRequirement` per tier, naming
  `requiredProbeCapabilities` (unique subset of `'structuredOutput'`,
  `'toolCalls'`, `'context'`) and an explicit positive `requiredContextTokens`
  when and only when `'context'` is required. Requirements apply to every
  member of the tier, including fallbacks. Missing or extra tier requirements
  throw `TypeError`.
- `observations`: synthetic `ProbeRequirementObservation` entries (up to 128).
  An observation matches a member only when `modelId`, `modelVersion`,
  `connectionId`, and `connectionVersion` all match exactly. Duplicate
  observations for the same target are treated as ambiguous and passed as
  missing evidence rather than merged across partial fields.

## Evaluation and output

Each member's structured output, tool call, and context checks are delegated to
`checkProbeRequirements`. Reordering `bindings`, `requirements`, or
`observations` does not change the result.

The deeply frozen result contains:

- `satisfied`: `true` only when every required check for every member in every
  tier is `'verified'`.
- `tiers`: per-tier coverage in readback order, with each member labeled
  `'primary'` or `'fallback'` and its check statuses.
- `issues`: every non-verified check reported by `tier`, `modelId`,
  `modelVersion`, `connectionId`, `connectionVersion`, `capability`, and
  `status` (`'missing'` or `'insufficient'`).

No tool call identifiers (`callId`, `resultCallId`), raw observation payloads,
or provider errors are included in the result.

## Limits

- This helper is internal to `@ctr/model-registry` and is not exported from the
  package entry point.
- It performs no live probes, no registry or storage reads/writes, no alias
  validation changes, and no routing activation or authorization decisions.
- Matching `modelIdentity` and `providerFingerprint` values confirm consistency
  between the supplied readback snapshot and connection bindings, but do not
  prove either source is authoritative. Callers remain responsible for sourcing
  trusted readback snapshots, bindings, requirements, and observations.
- Live endpoint qualification and owner-approved activation remain open.
