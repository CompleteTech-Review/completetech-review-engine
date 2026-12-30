# Borg archive coverage regressions

`compareBorgArchiveRegressions` reviews previous and head normalized Borg job
inventories against one shared, explicit list of required series. A requirement's
repository, series, exact selector, interval, and minimum count are the comparison
identity. It reports a regression only when a previously covered identity becomes
insufficient or absent in a complete head inventory. Each finding preserves source
locations and declared counts from both revisions.

Selectors that change to a pattern or otherwise become unsupported are listed under
`uncertainSelectors`, with the previous source locations and matching head
assessments. Conflicting observations, unknown counts, and other uncertain coverage
remain in the underlying revision reports and do not become regressions. If head
discovery is incomplete, regression and absence conclusions are suppressed and a
deterministic diagnostic is returned. Intervals and repositories remain distinct;
coverage in one scope cannot substitute for another.

Inputs are caller-normalized observations and explicit requirements. The coverage
review bounds each revision and requirements to 1,000 items and source observations
to 10,000 per revision. This helper does not fetch repositories, inspect archives,
execute tools or CI, select retention targets, or establish backup success or
recoverability. All findings have a `model_inferred` evidence ceiling and describe
only supplied configuration observations.
