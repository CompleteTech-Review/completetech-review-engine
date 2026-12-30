# ShipReady required-check explanation

`explainShipReadyWithRequiredChecks` presents required-check assessment results
alongside an existing `createShipReadySummary` output without altering its
computed workflow decision, blocking status, human-review requirement, or
specialist coverage.

## Design

- **Inputs:** A `ShipReadySummary` validated against `ShipReadySummarySchema`,
  a pull request `ShipReadyCheckBinding`, and `ShipReadyHeadRevalidationReaders`.
  Invalid summary inputs fail validation before any reader is called.
- **Revalidation:** Delegates required-check collection to
  `assessRequiredChecksWithHeadRevalidation`. When the binding changes or a
  rules or check inventory read is unavailable, the assessment fails closed with
  `status: 'unknown'` and an empty `checks` list.
- **Unavailable coverage vs. missing checks:** An unavailable inventory or
  revalidation failure is reported under `requiredChecks.uncertain` and in
  `requiredChecks.narrative` as uncertain coverage—never as evidence that
  required checks are missing.
- **Integration-specific contexts:** Each requirement entry retains its
  `integrationId` (or `null` for any integration), `rulesetId`,
  `rulesetSourceType`, and `rulesetSource` in both the structured `checks`
  array and the formatted explanation strings so identically named contexts
  from different integrations remain distinct.
- **Sanitization and schema:** Untrusted text (`context`, `rulesetSourceType`,
  and `rulesetSource`) passes through `sanitizePublishedText` in single-line
  mode. The returned object is validated by `ShipReadyCheckExplanationSchema`
  and contains a validated copy of the original summary.

## Scope and limits

This helper is a read-only offline composition over injected synthetic or
caller-supplied readers. It does not publish results to GitHub, modify policy,
change branch rulesets, or make network calls. Live GitHub App authorization,
token minting, API visibility, and publication integration remain outside this
module.
