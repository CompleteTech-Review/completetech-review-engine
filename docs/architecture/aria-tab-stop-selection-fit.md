# Static ARIA tab stop and selection fit

`inspectAriaTabStopSelectionFit` evaluates a caller-normalized snapshot. The caller supplies document and tablist ownership, explicit roles, selection, enabled state, effective focusability, sequential focus order, completeness, activation mode and settled state. Tab IDs are scoped to a tablist, and tablist IDs are scoped to a document, so nested lists and repeated IDs across documents remain independent.

For a complete and settled tablist in automatic activation mode, the validator compares its unique selected tab with the first enabled, effectively focusable tab in the supplied sequential focus order. It reports both tab IDs and source locations when they differ. Missing or non-contiguous order evidence, ambiguous selection, unresolved state, incomplete membership, transient state, and manual activation cannot produce a definite disagreement. A selected tab that is not enabled and focusable is also inconclusive.

The evidence level is Tier 0 `static_tool`; the criterion list and version are caller-supplied and are not verified. This check does not infer keyboard behavior, activation mode, ownership, browser behavior or WCAG compliance. The caller is responsible for the authenticity and accuracy of normalized states, focus order, membership and source locations.

Inputs are bounded to 200 documents, 2,000 tablists, 20,000 tabs and 1,000,000 aggregate string characters. Mapping versions are limited to 128 characters and each criterion to 128 characters.
