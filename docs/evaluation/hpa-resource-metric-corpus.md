# HPA Resource metric corpus v1

The fixed, fictional revisions in
`fixtures/evaluation/hpa-resource-metric-corpus-v1/corpus.json` exercise the
existing offline `assessHpaResourceMetrics` reviewer. The seeded revision has
invalid Resource target combinations in two files with the same HPA short name
and multiple metrics per autoscaler. The corrected revision repairs the seeded
targets; an independent clean revision provides a separate valid example.
Labels were authored from the manifest inputs and identify case, file, metric
index, resource name when present, and diagnostic reason.

Replay from the repository root:

```sh
pnpm --filter @ctr/review exec vitest run test/hpa-resource-metric-corpus.test.ts --maxWorkers=1
```

The test matches invalid observations to labels one to one using all label
fields and the case ID. Duplicate observations count as false positives.
Unknown observations are listed as unscored and do not enter precision or
recall. The local corpus result is 5 true positives, 0 false positives, 0
misses, precision 1, recall 1, and 2 unscored observations: unresolved quantity
syntax and unsupported `Value` target type. Valid observations in corrected and
clean revisions are not defect predictions. A perturbed label is checked to
produce a miss and a false positive.

This small deterministic regression corpus measures only the existing Resource
metric reviewer. It is not a representative quality estimate or a per-agent
quality floor. It excludes ContainerResource targets, competing autoscalers,
replica envelopes, YAML parsing, runtime behavior, and live cluster checks. It
does not change production behavior, companion evaluation data, quality floors,
or CI policy.
