# JourneyWise artifact reference conflicts

`assessJourneyTraceAttempts` accepts normalized attempt and artifact observations
scoped to an installation, repository and head. Artifact kinds are
`playwright-journey`, `screenshot` and `trace`; tiers are 1 or 2; outcomes are
`observed`, `test_reproduced` and `runtime_verified`. A reference is usable for a
failed, finding-linked attempt only when every observation for that reference
agrees on kind, tier and outcome. Exact replays collapse to one observation.
Conflicting references are excluded regardless of input order, while independent
unconflicted references from the attempt remain usable. Excluded and otherwise
unmatched refs are listed in `unmatchedEvidenceRefs`.

The strongest remaining usable outcome determines the evidence level:
`runtime_verified` outranks `test_reproduced`; `observed` does not raise the
model-inferred finding. The card and summary use the same availability notice.
If all references for an attempt conflict, no assessment is emitted for it and
the available records are reported as having no match. Incomplete collection
keeps the incomplete availability notice when no usable match remains. Passing
retries, other projects (even with the same test name), and unmatched references
cannot supply evidence to a failed attempt.

These are normalized caller-supplied observations. This adapter does not
authenticate project identity or provenance, inspect traces or screenshots,
verify outcomes, or establish collection completeness. Live artifact ingestion
and the owner decision about retaining or displaying screenshots and traces
remain open at the authorized ingestion boundary. Retry policy is unchanged.
