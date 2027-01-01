# JourneyWise Playwright artifact correlation

`correlateJourneyWiseArtifacts` accepts a normalized inventory from a caller that
has independently verified its source. The caller sets `sourceVerified: true`
only after that verification; the adapter does not authenticate a producer,
verify a signature, fetch artifacts, or inspect screenshot or trace bytes. The
inventory is bounded to 1,000 executions, 2,000 attachments, and 2,000 total
records. References and identifiers are restricted to short opaque safe IDs.

Every execution and attachment carries the installation, repository and head
SHA. An execution is identified by its run ID, attempt, project and case ID.
Attachments must match all four fields and the finding ID of an execution. The
project is part of the identity, so equal case names in different projects do
not collide. A screenshot or trace from an earlier attempt cannot attach to a
retry. Orphan attachments and conflicting uses of one artifact reference are
discarded and make the result incomplete. Installation, repository or head
mismatches reject the inventory.

Journey outcome evidence is sourced only from the execution record. Matching
screenshots and traces enter `assessJourneyWiseCi` as `observed` Tier 2 evidence,
so they can provide safe opaque references but cannot raise a finding's
evidence level. Only matching execution outcomes marked `test_reproduced` or
`runtime_verified` can raise it. Incomplete collection remains distinct from a
complete empty collection and is passed through to the assessment notice.

The returned `assessment` contains only generated opaque journey references and
validated artifact references that match the requested finding. It does not
return paths, URLs, case names, run IDs, raw records, or attachment contents.
This is an offline correlation adapter; trusted source verification and any
live Playwright capture or artifact retention policy remain caller and owner
responsibilities.
