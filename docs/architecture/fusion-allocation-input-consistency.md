# Fusion allocation input consistency

`allocateFusionCalls` in `packages/core/src/fusion-call-allocation.ts` previously
retained references to caller-supplied manifest objects and re-read `selected`,
`mandatory` and `compatibleGroups` across validation, candidate grouping and final
emission. If a later read mutated an earlier manifest, eligibility flag or group,
or if repeated iteration yielded different entries, the allocator could validate
one roster while grouping or emitting another.

## Change

`allocateFusionCalls` now performs a single indexed capture pass over `selected`,
`mandatory` and `compatibleGroups` before computing calls:

- Reads each `selected` entry and its `key`, `fusion`, `eligible` and
  `attribution` fields once into a detached local roster of primitive values.
- Validates integer lengths bounded by the catalog cap (`30`) and roster size,
  rejecting sparse, non-array, duplicate, unknown or malformed inputs with
  `{ ok: false }`.
- Snapshots `mandatory` into both a `Set<string>` and a frozen array passed to
  `evaluateSpecialistFusion`.
- Records compatible group membership once into a `Map<string, number>` using the
  captured `groupCount`.
- Builds per-group fusion candidates and emits final calls solely from the
  captured roster, preserving selection order and exact once-per-identity
  coverage.

Existing risk rules, protected keys (`data-guard`, `threat-sentinel`,
`trust-keeper`, `ship-ready`), catalog checks and fusion eligibility policy are
unchanged.

## Out of scope

No changes are made to the agent catalog, provider execution, runtime wiring or
fusion policy.
