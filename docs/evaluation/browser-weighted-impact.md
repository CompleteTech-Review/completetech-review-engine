# Browser weighted impact evaluation v1

[`browser-weighted-impact-v1/corpus.json`](../../fixtures/evaluation/browser-weighted-impact-v1/corpus.json)
contains two fixed synthetic audiences for replaying
`measureBrowserSupportUsageWeight`. Both use the same ten exact browser/version
targets, three required features, and table revision `synthetic-support-v1`.
The cohort includes exact versions `1` and `1.0`, a zero-weight control, and a
partially observed support status. No browser resolution or external support data
is involved.

The first case loses `css.grid` and `css.subgrid` on `northstar@1` (weight 50).
Three smaller targets recover, totaling 20. The second case newly affects
`northstar@1.0`, `foxglove@2`, `river@3`, and `river@3.1` (weights 15, 15, 10,
and 10), also totaling 50; three smaller targets recover, totaling 20. The
affected audience weight is equal while the exact affected target sets differ.
In both cases, `partial@1` has an uncertain `css.container` observation (weight
12), and an unsupported feature on the zero-weight control creates no witness.

The replay verifies exact target identities, witness feature lists, the
denominator and all bucket weights, validator version, table revision, and
`static_tool` evidence level. Each case has denominator 132: newly affected 50,
recovered 20, unresolved 12; the remaining weight 50 is unchanged. Across the
two cases, newly affected target identity scoring has 5 one-to-one true
positives, 0 extras, and 0 misses. Local precision is 5/5 = 1.00 and recall is
5/5 = 1.00. The two uncertain target witnesses are reported separately and are
excluded from those precision and recall denominators. These target scores do
not weight a match by audience share.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/browser-weighted-impact.test.ts --maxWorkers=1 --reporter=verbose
```

The replay also reverses target, feature, and observation order and checks that
the result is unchanged; the two-feature loss yields one target witness and
weight 50. These are local synthetic-fixture results. They do not measure
PlatformScout against a production corpus, set an owner-approved floor, or
establish correctness of browser data, browser resolution, or live execution.
