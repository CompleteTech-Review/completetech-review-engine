# Publication-aware acceptance-drop evidence

`detectPublicationAwareAcceptanceDrops(request)` in
`packages/evaluation/src/publication-aware-drops.ts` is a private, offline
evaluation helper that connects
[`scoreFeedbackPrecisionPublicationCohorts`](../evaluation/feedback-publication-cohorts.md)
to [`acceptanceDrop`](../evaluation/acceptance-drop.md) for two distinct RFC
3339 observation boundaries within one caller-authorized tenant.

## Offline inputs

The caller supplies:

- `tenantId`: the single authorized tenant scope; every finding and run must
  carry this exact tenant ID.
- `findings`, `runs`, `signals`: the tenant's findings, optional run metadata
  (presets), and captured feedback signals.
- `runPublications`: trusted `publishedAt` observations keyed by every
  `reviewRunId` referenced by a finding or supplied in `runs`.
- `findingPublications`: trusted `publishedAt` observations keyed by every
  `findingId` in `findings`.
- `boundaries`: exactly two distinct RFC 3339 instants (order-independent;
  normalized across timezone offsets and fractional-second padding).
- `options`: explicit caller-supplied `{ tolerance, minimumDecisions }` passed
  directly to `acceptanceDrop`.

## Behaviour

1. Tenant, request, option, signal, and publication inputs are snapshotted and
   validated before scoring. Cross-tenant findings or runs throw
   `FeedbackAlertError('tenant_mismatch')`.
2. `scoreFeedbackPrecisionPublicationCohorts` scores the cohort visible at each
   boundary, where a finding enters only when both its run and the finding
   itself have `publishedAt <= boundary`.
3. Output points are paired explicitly by the full
   `(agentId, preset, provider, model, modelRevision)` identity key. Groups
   absent at the prior boundary (for example, all records published late) or
   missing any dimension return no candidate.
4. `acceptanceDrop` is evaluated using only the caller-supplied options. Exact
   tolerance equality does not emit a candidate.
5. Affected finding IDs are derived from findings eligible at the current
   boundary:
   - Findings already eligible at the prior boundary use the same downward
     verdict transition rule as `detectFeedbackAcceptanceDrops` (`accepted` ->
     `rejected`, `undetermined` -> `rejected`, or `accepted` -> `undetermined`).
   - Findings that became eligible between the prior and current boundaries are
     included when their current verdict is `rejected` (newly visible
     rejection).
   - Unpublished, unchanged, improved, non-user, neutral, and reverted findings
     are excluded.
6. Returned results, candidate lists, candidate objects, snapshots, and
   `findingIds` arrays are frozen. When all runs and findings were already
   visible at or before the first boundary, results match
   `detectFeedbackAcceptanceDrops`.

## Limitations

- Publication observations, run metadata, model provenance, and tenant bindings
  are trusted caller-supplied inputs. This helper validates shape,
  completeness, uniqueness, and tenant equality, but does not authenticate
  historical records or fetch GitHub/production data.
- This helper does not select alert thresholds, read production stores, deliver
  notifications, or export a public API from `@ctr/evaluation`.
