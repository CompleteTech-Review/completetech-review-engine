# Radon threshold crossings

`compareRadonThresholdCrossings` compares two caller decoded Radon inventories
using `projectRadonComplexity` validation. Both inventories must use the same
caller authenticated pinned Radon version and integer threshold. The caller
provides explicit one-to-one associations with exact path, function name, and
start/end coordinates. Names alone are never used to infer identity, so methods
with duplicate names and functions moved to new coordinates remain unassociated
unless the caller explicitly links their exact locations.

Scores are compared directly, including baseline scores at or below the
threshold. The result separates newly excessive, persistent, recovered, and
within-threshold associations. Equality is within threshold. Unmatched measured
functions and files that could not be measured are listed separately; parser
error text is intentionally omitted from the comparison. Current function
locations retain changed-line attribution from the after inventory.

This is internal, bounded, offline evidence. It does not parse source, execute
Radon, establish inventory completeness, or infer associations. Complexity is
review evidence and does not by itself block review. Tool execution, version
pinning, and association quality remain the caller's responsibility.
