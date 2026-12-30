# dbt cycle impact labeled corpus

`packages/evidence/test/dbt-cycle-impact-corpus.test.ts` evaluates
`compareDbtLineageCycles` with five inline normalized base/head manifest pairs. The
expected labels are stated separately from comparator output and identify newly cyclic
models and downstream dependent models by exact `unique_id`. The cases cover a
persistent cycle with a new dependent, a new loop reachable from multiple models, a
clean diamond, a cycle repaired in head, and an unresolved base dependency that makes a
head loop uncertain.

Membership and downstream impact are scored as separate per-model sets. Precision is
true positives divided by predicted positives; recall is true positives divided by
expected positives. An empty prediction or label set scores 1 for the corresponding
undefined denominator. The fixture asserts exact aggregate counts and exact labels per
case, so equal role totals cannot hide a membership/impact swap. Every reported cycle
witness is also checked as a closed sequence whose consecutive edges occur in that
case's head manifest.

The fixtures assume normalized `unique_id`, `resource_type`, and `depends_on.nodes`
records are authoritative. The unresolved-base case intentionally labels no newly
introduced membership because available base lineage cannot establish that the cycle
was absent. All output remains `model_inferred` and describes these supplied references
only. This corpus does not run dbt, parse project SQL, sample production manifests, or
measure DataSteward end-to-end review behavior; live manifest acquisition and integrated
agent evaluation remain open.
