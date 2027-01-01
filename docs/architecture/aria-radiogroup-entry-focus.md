# ARIA radiogroup checked entry focus

`inspectAriaRadiogroupEntryFocus` is an internal, bounded `@ctr/evidence` helper
for caller-normalized snapshots. It compares the checked radio with the unique
earliest sequentially focusable enabled radio in a settled, complete, single
selection `radiogroup` using roving tabindex.

The caller supplies group-local IDs, radio roles and state, group membership,
sequential focus order, source locations, and completeness. Reordered input
nodes do not affect the result. Radio IDs are only compared inside their
caller-identified group, and duplicate IDs in different groups or documents do
not collide. A mismatch observation preserves both source locations and the
caller-supplied WCAG criteria under the `static_tool` / Tier 0 evidence
convention.

Toolbar groups and active-descendant management are returned as separate
unknown outcomes. Missing checked selection, multiple selection, incomplete or
uncertain membership, transient state, and unknown or non-unique focus entry
also remain unknown and emit no observations. The helper does not simulate
keyboard events, inspect a DOM, run an accessibility tool, or verify browser or
assistive technology behavior. Callers must authenticate and bind normalized
observations, source locations, and WCAG mappings to the reviewed snapshot.
