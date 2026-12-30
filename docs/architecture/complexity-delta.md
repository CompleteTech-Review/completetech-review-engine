# PerfLens complexity delta

`compareComplexity` compares two caller-normalized snapshots for one named metric
and one measurement version. Each observation supplies a non-negative safe integer
value, display name, source file and line, plus a stable function identity. The
identity is the only matching key: file and line are descriptive and can change
between revisions. A function that appears in both snapshots gets before, after
and signed `after - before` values. New and missing functions have a null change,
so absence is never converted to a measured zero. Results are sorted by identity.

The metric and measurement version must agree across snapshots. Duplicate function
identities, invalid counts and malformed observations are rejected. Same display
names in different files remain distinct when their stable identities differ.
The caller must supply independently established identities that survive edits,
including moves, and must ensure each snapshot's observations are complete. If an
identity cannot be established unambiguously, the caller must not pair the
observations under that identity; this helper does not infer identity from names,
paths or line numbers.

This is an offline comparison of normalized data. It does not parse source, choose
or calculate a complexity metric, run PerfLens or any tool, assess thresholds,
benchmark, or make a performance verdict. Its result is marked `model_inferred`;
that label does not establish that a tool ran or that the inputs are complete or
trustworthy. No tests, drills, load tests or runtime measurements are implied.
