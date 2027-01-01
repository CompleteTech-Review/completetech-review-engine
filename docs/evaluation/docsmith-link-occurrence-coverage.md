# DocSmith link occurrence coverage

`evaluateDocSmithLinkOccurrenceCoverage` accounts for repeated occurrences of the
same external destination when a single CI check covers multiple documentation
locations. It stays internal to `@ctr/review` and is not re-exported from the
package entrypoint.

## Inputs and scope

The helper accepts a caller-authenticated, offline snapshot containing:

- `scope`: `installationId`, `repositoryId`, and 40-character lowercase hex `headSha`.
- `inventoryAvailable`: whether the occurrence check inventory is available.
- `occurrences`: opaque finding identities with `evidenceLevel`, repository-relative
  `source.path`, positive integer `source.line`, and opaque `destinationId`.
- `checks`: head-bound CI check records with opaque `checkId`, evidence `source`,
  opaque `destinationId`, and normalized `status`.
- `associations`: explicit head-bound mappings from `checkId` to `occurrenceId`
  carrying `sourcePath`, `sourceLine`, and `destinationId`.

All schemas use `z.strictObject` and reject raw URLs, query strings, response bodies,
or unknown fields. No URLs are fetched and no redirects are followed.

Duplicate occurrence IDs, duplicate check IDs, scope mismatches on checks or
associations, and unavailable inventories that still carry checks or associations
throw errors.

## Exact projection rules

An association projects its check into `evaluateDocSmithExternalLinkResults` only
when all of the following match:

- `association.checkId` resolves to a check in the snapshot.
- `association.occurrenceId` resolves to an occurrence in the snapshot.
- `association.sourcePath` equals `occurrence.source.path`.
- `association.sourceLine` equals `occurrence.source.line`.
- `association.destinationId` and `check.destinationId` both equal
  `occurrence.destinationId`.

Unmatched, moved, cross-destination, or dangling associations are counted in
`coverage.ignoredAssociations` and are never projected. A `broken` check for the
same destination cannot promote an unlinked occurrence, and `static_tool` evidence
never escalates a finding's evidence level.

## Coverage summary and empty agreement

`coverage` reports `status` (`inventory-unavailable`, `empty`, or `evaluated`),
`occurrenceCount`, `observedOccurrences`, `unobservedOccurrences`,
`unobservedOccurrenceIds`, `ignoredAssociations`, and per-outcome counts
(`broken`, `transient`, `restricted`, `skippedDomain`, `unresolvedRedirect`,
`passed`). Unobserved occurrences are tracked separately from transient, restricted,
and broken outcomes.

When the inventory is available and no verified checks match, `summary` and every
card's `ciEvidence` both report `No external link evidence available.` When the
inventory is unavailable, `summary` and every card's `ciEvidence` both report
`External link evidence availability is unknown.`, each card reports
`inventory-unavailable`, and `unobservedOccurrences` stays `0` because coverage is
unknown.

## Remaining limits

This helper works only on caller-normalized offline snapshots with opaque
identifiers. Live CI ingestion, inventory authentication, stable cross-head
destination identity generation, and wiring into live DocSmith review cards remain
open integration work outside this module.
