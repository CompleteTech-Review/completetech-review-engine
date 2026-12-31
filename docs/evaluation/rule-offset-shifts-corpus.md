# Prometheus rule query offset shifts v1

The [corpus](../../fixtures/evaluation/rule-offset-shifts-v1/corpus.json) contains
seven synthetic PRs with hand-labeled base and head comparisons. Four defect PRs
seed five shifts in retained groups. One group moves files as its offset increases
by 30,250 ms. Another decreases by 30,250 ms across two agreeing declarations.
A third PR shifts two groups from and to explicit zero. In the fourth, only the
search ruleset changes its `errors` group, while the catalog ruleset keeps the
same group name in a separate file. The three clean PRs rewrite `1m30s` as
`90s`, rewrite `0` as `0ms`, or change only the evaluation interval.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/rule-offset-shifts-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest checks the case inventory and every field returned by the internal
[`comparePrometheusRuleQueryOffsets`](../architecture/prometheus-rule-query-offset.md)
helper. The scorer matches each change to one unused label within its PR, then
sums the counts across PRs. A match requires the ruleset, group, direction,
both offsets, signed `deltaMs` (head minus base), both ordered lists of file and
line locations, and the policy decision. Clean comparisons add no true positives.

| Run                            | True positives | False positives | Misses | Precision | Recall |
| ------------------------------ | -------------: | --------------: | -----: | --------: | -----: |
| Focused replay                 |              5 |               0 |      0 |      1.00 |   1.00 |
| Duplicate one shift            |              5 |               1 |      0 |       5/6 |   1.00 |
| Drop one shift                 |              4 |               0 |      1 |      1.00 |   0.80 |
| Duplicate one and drop another |              4 |               1 |      1 |      0.80 |   0.80 |

Reversing direction while preserving magnitude also yields one extra and one
miss. The same penalty applies to a wrong sign, a wrong location on either side,
or a correct shift assigned to a clean PR.

These scores cover only normalized, complete inventories with fixed offsets.
A defect label marks a seeded configuration shift. The helper leaves policy
unevaluated. This replay does not parse YAML, run promtool, query Prometheus,
predict outages or measure the full SignalWatch agent. The external evaluation
corpus, owner-set quality floors and CI regression policy remain unchanged.
