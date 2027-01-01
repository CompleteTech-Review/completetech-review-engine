# Static radiogroup accessible name loss

`evaluateAriaRadiogroupNameLoss` compares complete caller-normalized tree snapshots
and reports a retained `radiogroup` whose computed name changed from `resolved` to
`missing`. Identity is the caller supplied `(documentId, treeScopeId, stableId)`;
duplicate identities are invalid. Current group locations are attributed to changed
source lines, with both baseline and current locations preserved.

The caller supplies the normalized role, name status, provenance, and versioned
ARIA/WCAG rule mappings. A confirmed replacement naming mechanism is represented by
`nameStatus: resolved` and is retained, regardless of whether its source is
`aria-label`, `aria-labelledby`, a native label, or another valid source. The helper
does not infer a group name from radio option labels. Caller-supplied
`groupStableId` associates each radio option with its group; option labels are
collected separately and sorted for deterministic output. Reordered tree rows or options do
not change the result.

Only a previously resolved group that remains a radiogroup with a confirmed missing
name can produce a finding. Previously unnamed groups are ignored. Indeterminate,
unavailable, and unsupported name computations remain inconclusive. Inputs are
bounded to 1,000 elements per snapshot; snapshots must be marked complete. Missing
role-rule mapping coverage yields an unmapped diagnostic with no WCAG criteria.

This internal `@ctr/evidence` helper is offline and static. It does not inspect
markup, resolve dynamic naming sources, execute a browser or checker, or make
assistive technology or conformance claims. `static_tool` is the evidence ceiling.
