# PerfLens JMH environment fit

`assessPerfLensJmhEnvironmentFit` is a private offline projection in
`packages/review`. It delegates to the existing JMH comparison adapter only
when independently supplied base and candidate environment identities match.
Each identity is bound to its repository, installation, reviewed head, selected
benchmark, and revision, and contains opaque normalized runtime, harness, and
machine profile identifiers.

Missing or stale profile identities produce an unknown, incomplete environment
assessment with no evidence references. Conflicting duplicates are rejected.
A difference in any of the three profile identifiers makes the score comparison
inconclusive. When profiles match, the existing adapter retains control of score
direction, attestation, and evidence ranking. The projection preserves any
stronger existing evidence level and returns no environment details, raw JVM
arguments, or host data.

These bounded local fixtures verify projection behavior and binding checks only.
The caller must independently establish that identities are trustworthy and
represent the executions. The helper does not authenticate reports, run JMH,
inspect machines, contact external systems, or establish real-world
comparability. Those properties remain unproven by these fixtures.
