# Browser feature fallback checks

`checkBrowserFeatureFallbacks` projects explicitly declared feature usage and
fallback paths through `checkBrowserSupport`. Each usage has a primary feature
and source location. Its `fallbackPaths` are alternatives; every `requirements`
feature in one path must be supported for that path to count as supported.
Requirement entries carry their own source coordinates. Results retain the
primary diagnostics independently and expose supported, incompatible, and
unresolved fallback paths for each exact browser and version.

A path is incompatible for one target when at least one required feature has a
known `unsupported` table entry. A path is supported only when every required
feature has status `supported`. Partial support, flags, missing entries, missing
targets or table data, conflicting entries, and unknown entries remain unresolved.
When `expectedTableRevision` is provided, a revision mismatch makes all fallback
path outcomes unresolved while preserving the primary findings. Repeated exact
target tuples are evaluated once.

The input must already contain normalized feature identifiers, source locations,
exact browser/version targets, and an offline support table. The optional expected
revision lets a caller bind the table to a known pin. This module does not infer
feature detection from source code, fetch or refresh support data, verify the
origin of inputs, or execute browsers. Results are `static_tool` evidence and do
not establish that a fallback is selected or works at runtime.
