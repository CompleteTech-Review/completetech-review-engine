# Offline REUSE component coverage

`evaluateReuseComponentCoverage` joins the existing caller-normalized REUSE file
coverage result to a caller-supplied component inventory. It is an internal,
offline, pure helper: it performs no filesystem scan, ownership inference, tool
execution, or legal assessment.

## Mapping behavior

Each component has a unique non-empty name and an explicit list of normalized
repository-relative paths. A path may occur under multiple components to model
shared files, but cannot be repeated within one component. Component names and
paths are sorted deterministically. Component assignment rows retain each
component relationship; repository summary counts use unique paths so a shared
file contributes once.

The join reports REUSE inventory files that have no component assignment and
component paths absent from the REUSE inventory. A path absent from the REUSE
inventory is not treated as an observed metadata gap. Existing coverage statuses
are carried through, including `unobserved_incomplete` for absent observations
in an incomplete scan. Observed absent license or copyright flags remain
confirmed metadata gaps under the input's caller-provided completeness.

## Bounds and evidence

The helper accepts at most 1,000 components and 10,000 path assignments, limits
component names to 256 UTF-16 units and paths to 1,024 UTF-16 units, rejects
duplicate component names and duplicate assignments, and returns at most 200
diagnostics while preserving the total count. Inputs are exact normalized POSIX
paths; no normalization or ownership guessing is performed.

The result preserves the file coverage result's evidence level and completeness.
Only caller-asserted executed provenance can reach `static_tool`, and the helper
does not verify execution. The evidence level remains a ceiling, not a legal or
release conclusion.
