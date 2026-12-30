# Alert finding links in the quality alerts preview

`/dashboard-preview/quality-alerts` now binds fictional alert finding IDs to local
fictional finding detail records using accessible same-page anchors.

## Matching rule

Each finding detail is keyed to the full affected series and observation snapshot:

- `agentId`
- `preset`
- `provider`
- `model`
- `modelRevision`
- `asOf`
- `findingId`

A finding ID renders as a same-page link only when the alert's current observation
has all series dimensions present (non-null) and there is an exact, unambiguous
single matching `FindingDetail` record for that key. Unmatched IDs, duplicate
(ambiguous) records, and observations with missing series dimensions remain plain
text marked `(details unavailable)`.

## Fragment uniqueness

Anchors use a deterministic, URL-safe ID derived from the sanitized agent ID,
sanitized finding ID, and a hash of the full serialized key tuple. All generated
IDs are allocated against a page-scoped `Set` that includes section headings and
agent fragments, preventing collisions even when the same finding ID appears under
different model revisions or multiple alerts for the same agent.

## Boundaries

The preview remains strictly offline and fixture-only. It does not choose
thresholds, send notifications, call the acceptance-drop detector, or fetch
customer findings. Production alert delivery, threshold policy, and authorized
finding links remain owner decisions outside this preview.
