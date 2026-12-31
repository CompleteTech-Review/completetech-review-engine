# Event unit changes evaluation corpus v1

This local synthetic corpus evaluates `compareAnalyticsPropertyUnits` against
hand-labeled defect and clean PR fixtures using same-named numeric properties on
unrelated events. The five cases cover:

- `ms-to-s-unit-drift` (defect): `checkout_completed.duration` switches from
  `ms` to `s` across moved source locations while `upload_completed.duration`
  stays `ms`.
- `percent-to-ratio-unit-drift` (defect): `discount_applied.rate` switches from
  `percent` to `ratio` across moved source locations while
  `search_filtered.rate` stays `percent`.
- `moved-source-unchanged-unit` (clean): `checkout_completed.duration` and
  `discount_applied.rate` move to new source locations with unchanged units.
- `newly-introduced-field` (clean): `onboarding_completed.duration` is added in
  `after` while existing `step_count` stays unchanged.
- `sibling-event-only-change` (defect): `upload_completed.duration` switches
  from `ms` to `s` across moved source locations while unrelated sibling
  `checkout_completed.duration` stays `ms`.

Labels require exact diagnostic code, event, property, numeric type, before and
after units, before and after source locations, and `model_inferred` evidence
level. Scoring matches diagnostics strictly within each PR case.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/event-unit-changes-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 3 true positives, 0 false positives, 0 misses, precision
1.00 and recall 1.00. The test asserts the complete case inventory and literal
expected results, then injects a duplicate diagnostic into `ms-to-s-unit-drift`
(3 true positives, 1 false positive, 0 misses, precision 0.75, recall 1.00) and
drops the true diagnostic from `percent-to-ratio-unit-drift` (2 true positives,
0 false positives, 1 miss, precision 1.00, recall 0.67).

This measures only exact offline comparison output for this small synthetic
normalized corpus. It does not execute analytics schema extraction, infer units
from property names, evaluate live PR review pipelines, modify external corpora,
or establish an owner-approved quality floor or regression gate. The companion
evaluation repository and owner decisions on per-agent floors and CI policy
remain open.
