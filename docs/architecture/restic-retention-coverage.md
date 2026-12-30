# Restic retention coverage (RecoveryGuard)

`reviewResticRetentionCoverage` performs an offline RecoveryGuard check that
compares caller-normalized restic snapshot retention declarations against
independently supplied minimum counts.

## Offline contract

- **Explicit scope matching**: Every requirement and declaration is scoped by
  exact `(repository, hostId, groupId, period)` identity. Two repositories that
  share a host are assessed independently, and one backup group is never assumed
  to protect another.
- **Like-period comparison**: Supported periods are `last`, `hourly`, `daily`,
  `weekly`, `monthly`, and `yearly`. Each period is compared strictly against
  requirements for the same period. Overlapping retention periods are never
  summed or converted across periods.
- **Status semantics**:
  - `unlimited`: All matching declarations are resolved, known, and explicitly
    unlimited in a complete inventory.
  - `sufficient`: All matching declarations agree on a finite count greater than
    or equal to the required minimum (including exact equality) in a complete
    inventory.
  - `shortfall`: All matching declarations agree on a finite count strictly less
    than the required minimum (including `0`) in a complete inventory.
  - `missing`: A required period has no matching declaration when
    `inventoryComplete` is `true`.
  - `unknown`: Any uncertainty prevents a definitive verdict —
    `incomplete-inventory`, `missing-declaration` (when inventory is incomplete),
    `missing-requirement`, `unresolved-grouping-rule`, `unknown-retention-value`,
    or `conflicting-declarations` (including `unlimited` versus a finite count).
    No winner is chosen among conflicting declarations.
- **Findings and source locations**: Non-passing assessments (`shortfall`,
  `missing`, and `unknown`) are emitted in `findings` with `model_inferred`
  evidence level, uncertainty reasons, and deterministically sorted `{ file, line }`
  source locations.
- **Bounds and validation**: At most 1,000 requirements, 1,000 declarations, and
  10,000 source references are accepted. Identifiers are bounded ASCII strings
  (max 128 characters). Requirement minimum counts must be safe integers `>= 1`;
  declaration counts must be safe integers `>= 0`. Malformed, duplicate-required,
  sparse, or oversized inputs throw a generic `invalid normalized input` error
  without echoing input values. Outputs are deterministically sorted and inputs
  are never mutated.

## Evidence level and limits

Every report, assessment, and finding carries `evidenceLevel: 'model_inferred'`
and `agentId: 'recovery-guard'`.

No default retention policy is inferred, no restic command is invoked, no
snapshot or repository is accessed, and no claim is made about backup execution,
snapshot existence, or restore success.

## Integration status

This helper is standalone under
`packages/evidence/src/restic-retention-coverage.ts` and is not wired to the
package root export, tool-pack sandbox, RecoveryGuard manifest, or UI. Live
configuration normalization, authenticated provenance, and CI integration
remain open work.
