# Hierarchy Release item binding

`bindHierarchyReleaseItems` connects the deterministic output of
`buildPlanHierarchy` to `proposeReleaseFieldValues`. The caller supplies one
issue-key to Project-item mapping for every hierarchy issue and one milestone-key
to observed milestone-ID mapping for every decided release. Mapping order does
not affect the result, and duplicate destinations, missing or extra keys, and
stale IDs are rejected.

The helper checks each mapped milestone ID against the complete observed
milestone inventory and requires its current title to exactly match the decided
release title in the hierarchy. It creates an assignment only when that specific
issue has a milestone key. A child with no release stays unscheduled even if an
ancestor has one. Item identities are supplied explicitly and are never inferred
from issue titles or display names.

The result includes the filtered `ReleaseFieldInput` and sorted proposals. The
caller can pass that input, the same complete observations and inventory, and
readback observations to `comparePlannerReleaseReadback`; swapped option values
then appear as mismatches. The flow is an offline handoff only: it makes no
GitHub calls, creates no Project or items, posts no receipt, and does not assert
authorization, approval, or observation freshness.
