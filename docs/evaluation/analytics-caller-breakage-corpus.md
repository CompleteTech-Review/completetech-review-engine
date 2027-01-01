# JourneyWise analytics caller breakage corpus v1

`packages/evidence/test/fixtures/evaluation/analytics-caller-breakage-corpus-v1/corpus.json`
is a synthetic replay of three schema transitions. Labels are written in the
fixture from the declared schema and call-site facts, independently of either
comparator's output. The replay invokes both `compareAnalyticsEventSchemas` and
`compareAnalyticsEmissionRegressions` for every case.

The new-required-field case adds `purchase_submitted.merchant_ref`. One caller
already supplies it with the declared string type and is a clean control; a
second omits it; a third supplies it as a number. The same case includes a
pre-existing `amount` type error, which must remain persistent. Each caller
observation is matched by failure kind, event, property, relative source path,
and line. The schema lane is matched separately by change kind, event, and
property. Consequently the one schema delta counts once, while the emission
comparison attributes two new failures to their individual call sites.

The repair case changes `refund_issued.reason_code` from string to number while
the caller supplies a number. It records one schema type delta and a clean
caller result: the old schema would reject that caller, while the reviewed
schema accepts it. The incomplete case includes a dynamic property site and
keeps its incomplete-schema and dynamic-properties observations in an
unavailable-evidence bucket, outside precision and recall.

Measured on complete cases, schema deltas have 2 true positives, 0 false
positives, and 0 misses: precision `2/(2+0) = 1` and recall `2/(2+0) = 1`.
New caller regressions have 2 true positives, 0 false positives, and 0 misses:
precision `2/(2+0) = 1` and recall `2/(2+0) = 1`. Persistent caller failures
have 1 true positive, 0 false positives, and 0 misses: precision `1/(1+0) = 1`
and recall `1/(1+0) = 1`. Two clean call-site controls and the repaired call
site produce no new or persistent caller failure. The incomplete case is not
scored as a clean result or as a miss. Perturbing one expected caller's event
label yields 1 true positive, 1 false positive, and 1 miss (precision and
recall `1/2`). Matching consumes each expected label at most once within its
case and lane.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/analytics-caller-breakage-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

This measures only these offline comparisons over synthetic, caller-normalized
inventories. All evidence remains `model_inferred`; the replay does not prove
inventory completeness, source authenticity, runtime emission, actual caller
breakage, or repair behavior in a live system. It does not evaluate the
JourneyWise agent or set a model quality floor, and it does not add a CI gate.
