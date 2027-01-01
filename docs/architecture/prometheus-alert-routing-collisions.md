# Prometheus alert routing collisions

`comparePrometheusAlertRoutingCollisions` compares complete, caller-normalized
promtool test observations before and after a rule change. Each observation has
a stable case identity, an evaluation timestamp in integer milliseconds, and
the evaluated alert labels. The caller supplies the exact routing label names
to include in grouping keys. A key includes the evaluation timestamp and each
selected label's presence and value, so a missing label remains distinct from a
label present with the empty string.

The comparator groups observations on each side and reports only after-groups
that contain identities from at least two different before-groups. An existing
group is therefore not reported as newly merged. Results list sorted case
identities rather than every pair. Output is bounded to 1,000 groups and 100
identities per group; truncation flags identify omitted results.

Both sides must be complete and contain exactly one usable observation for each
same identity. A missing side, evaluation, timestamp or labels object, or a
side marked incomplete returns `status: incomplete` and no groups. Invalid
shapes, duplicate identities, invalid label names, and oversized inputs throw.
Evaluation times and selected routing labels are the full grouping contract;
unselected labels do not distinguish groups.

The evidence ceiling is `static_tool`. The helper does not parse test files,
execute promtool, evaluate PromQL, validate observation provenance, or establish
that an alert fired. It reports static grouping collisions in supplied test
observations and makes no claim about actual notifications or external routing
policy.
