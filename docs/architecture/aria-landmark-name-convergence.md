# Static navigation landmark name convergence

`evaluateAriaLandmarkNameConvergence` compares caller-normalized before and after
inventories of retained navigation landmarks. It reports newly equal resolved
names when the landmarks serve explicitly distinct navigation purposes.

## Input and comparison

Each landmark has a stable caller-provided identity within a page and tree scope,
a caller-resolved role, accessible name and navigation purpose, and a repository
source location. The helper does not compute accessible names or infer purposes.
Names and purposes supplied as `null` are unresolved and cannot establish a
collision. Inventories and normalized fields are bounded and validated; duplicate
identities are rejected.

Landmarks are paired across revisions by `(page, treeScope, id)`. Pair comparison
is limited to the same page and tree scope. A finding requires unequal resolved
names before, equal resolved names after, and unequal resolved purposes in both
revisions. Consequently, pairs that already shared a name are not newly reported,
including intentional repeats of identical navigation. A converged pair is
reported only when at least one current source location is on a changed line.
Both current source locations are included. Results are deterministic and carry
the caller mapping version and WCAG mapping.

## Evidence limits

This is bounded offline comparison of caller-normalized evidence with a
`static_tool` evidence ceiling. It does not parse source, execute a browser, or
implement accessible name computation. The caller is responsible for accurate
page and scope boundaries, stable identities, resolved values, inventory
completeness, and binding source locations to the reviewed revisions.
