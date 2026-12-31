# Prometheus alert test value assertions

`@ctr/evidence` exposes an offline comparator for caller-normalized promtool
alert test inventories. The caller supplies complete or unavailable inventories,
stable test IDs, evaluation instants, alert names, exact label maps, parsed
annotation reference classifications, and expected annotation values from the
test case. A test alert matches only when its test ID and evaluation instant
match, and its alert name and complete label set match. Label and map key order
does not affect identity.

For an annotation explicitly classified as referencing the numeric sample value,
the comparator checks whether the corresponding test case still supplies an
expected value. If the expectation was present in base and is absent in head, it
reports `missing-sample-value-expectation`, including other expected annotation
names that remain. A caller-classified ambiguous reference produces an
`ambiguous-sample-value-reference` diagnostic when the previous expectation is
otherwise lost. Annotation contents are not copied into diagnostics. Reordered
labels and unchanged expectations are clean. A changed evaluation instant is a
different test identity and is not compared as the same case.

Inputs are bounded to 5,000 cases, 20,000 alerts, and 100 annotation names or
entries per alert; strings have fixed length bounds. Malformed or duplicate
normalized identities are rejected with a generic error. An omitted or
parse-failed inventory returns `incomplete` without loss diagnostics. Results
are deterministically sorted and carry validator version `1.0.0` and the
`static_tool` evidence ceiling.

This comparator trusts the caller's normalization and template-reference
classification. It does not parse Prometheus rule files or promtool fixtures,
interpret arbitrary templates, run PromQL or `promtool`, or establish that a
test passed. The evidence does not authenticate the inputs or prove a tool ran.
