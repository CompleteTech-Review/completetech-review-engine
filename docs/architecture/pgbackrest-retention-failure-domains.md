# pgBackRest retention failure domains (RecoveryGuard)

`reviewPgBackRestRetentionFailureDomains` and
`comparePgBackRestRetentionFailureDomains` evaluate whether a pgBackRest stanza
retains enough independently placed copies meeting the same explicit retention
objective. They live in
`packages/evidence/src/pgbackrest-retention-failure-domains.ts` as internal
evidence helpers; they are not exported from the package entry point or wired to
a UI.

## How it works

The evaluator composes `reviewBackupRetention` with caller-supplied
repository-to-failure-domain bindings and an explicit `minDistinctDomains` per
`(stanza, kind)` objective:

- For each stanza objective, every repository declared for that stanza or bound
  to a failure domain for that stanza is evaluated against the same retention
  objective (`quantity`, optional `unit`, and `kind`).
- Time retention is normalized to hours by `reviewBackupRetention`; `full-count`
  and `time` objectives are never converted into each other.
- Multiple qualifying repositories bound to the same failure domain count only
  once toward `qualifyingDomainCount`.
- Identical duplicate bindings for the same `(stanza, repository, domain)` are
  deduplicated while keeping all sorted configuration source references.
- Conflicting bindings (multiple distinct domains for the same
  `(stanza, repository)`) mark that repository's placement as `unknown` with
  `conflicting-domain-bindings`.
- Different stanzas are isolated; repositories in another stanza never count.

## Proven shortfall vs unknown

- `sufficient`: `qualifyingDomainCount >= minDistinctDomains`.
- `shortfall`: `inventoryComplete` is `true` and even under the best possible
  resolution of unknown placements or unknown retentions,
  `maxPossibleDistinctDomains < minDistinctDomains`. Shortfall repositories
  never contribute to `maxPossibleDistinctDomains`, and repositories with
  unknown retention in an already-qualified domain do not add extra potential
  domains.
- `unknown`: `inventoryComplete` is `false`, or resolving missing/conflicting
  bindings or unknown retentions could raise the distinct qualifying domain
  count to `minDistinctDomains`.

## Base vs head comparison

`comparePgBackRestRetentionFailureDomains` runs both revisions independently
against the same explicit objectives (rejecting mismatches with
`invalid normalized input`) and classifies transitions:

- `lostIndependence`: moved to `shortfall` when previously not a `shortfall`
  (including when every repository still meets its individual retention
  objective).
- `persistentShortfalls`: `shortfall` on both revisions.
- `recoveredIndependence`: moved from `shortfall` to `sufficient`.
- `newlyUnknown`: moved from `sufficient` or `shortfall` to `unknown`.

## Scope and limitations

All outputs are `model_inferred` configuration observations and retain source
file/line references for declarations and bindings. No repository is accessed,
no topology is assumed or verified, no retention defaults are invented, and no
backup or restore success is claimed.
