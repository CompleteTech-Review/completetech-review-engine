# Review preview customer CI availability

The fictional review preview at `/dashboard-preview/review` displays per-agent
customer CI evidence availability in both the review summary and each agent card.

## Shared typed observation

`AgentStagesData` accepts an optional `ciAvailability` field of type
`CiAvailabilityObservation`, carrying one of three states:

- `available`: customer CI evidence is available for the reviewed head. The text
  states that availability does not establish test execution or finding
  reproduction.
- `none`: no customer CI evidence exists in the completed inventory for the
  reviewed head. The text states that this review did not run customer tests.
- `unknown`: collection is incomplete for the reviewed head. Absent or `null`
  observations also resolve to `unknown` so missing data is never shown as
  absence.

`CiAvailabilityNotice` and `CiAvailabilitySummary` render the same fixed wording
from `ci-availability.tsx` and never copy customer report messages into the card
or summary. When duplicate display names share a review, entries are keyed and
labeled with their stable `id`. Existing `role="status"` live regions on
`AgentStages` and `TimelineStatus` remain unchanged so focus and announcements
are preserved during updates.

## Offline boundary

All preview fixtures in `apps/web/app/dashboard-preview/review/page.tsx` are
fictional and demonstrate all three states (`unknown`, `none`, and `available`)
offline. This change does not modify the live dashboard, evidence policy, or
design tokens, and it does not connect to GitHub, ingest CI uploads, run scans,
or execute customer tests.

## What stays open

Wiring authorized, head-bound customer CI snapshots into the live dashboard
requires owner decisions on trusted producers and source correlation, plus the
upstream ingestion and delivery dependencies referenced by `#599`, `#601`,
`#603`, and `#830`.
