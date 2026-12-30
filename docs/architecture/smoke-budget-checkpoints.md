# Offline engine smoke budget checkpoints

`runEngineSmoke` measures its full run with one monotonic clock. It checks elapsed
time after each quality corpus is loaded, before and after each mock review case,
and immediately before readiness starts. The final sample remains the reported
elapsed time. A sample that is nonfinite or less than the previous sample fails as
`invalid_input`; elapsed time greater than the configured budget fails as
`budget_exceeded`. Equality passes. A failed run produces no successful partial
report, and a crossed budget prevents the next case, corpus load, or readiness stage
from starting.

The controlled-clock tests spy on corpus loading, mock review execution, and
readiness execution to prove which stages start before each failure. The separate
`engine-smoke.test.ts` continues to run the checked-in behavioral and markdown
corpora through the real offline path.

This provides local evidence for budget enforcement only. The checked-in corpora,
mock reviewer, and readiness policy do not establish hosted CI timing, live provider
quality, or a production budget. CI maintainers must measure the hosted check, and
the repository owner must choose any production threshold and required-check policy.
