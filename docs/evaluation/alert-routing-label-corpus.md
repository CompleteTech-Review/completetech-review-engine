# Prometheus alert routing and loss corpus v1

The synthetic fixture at
`packages/evidence/test/fixtures/evaluation/alert-routing-label-corpus-v1/corpus.json`
replays the alert loss and routing label helpers together. Expected observations
are authored in the fixture independently of helper output and scored one to one
by case, source helper, diagnostic kind, rule identity, and changed routing key.
Scored observations contain source attribution and declaration identity only;
raw label values are not copied into the diagnostics or scoring keys.

The changes case contains one vanished alert, a retained alert with its `team`
label removed, and severity changes for `DiskPressure` in two supported scopes.
The two equal alert names remain distinct by file and group. A clean control
changes only an annotation and reorders labels. A repaired revision has no
observations. An omitted base inventory and incomplete label extraction are
recorded as unavailable evidence and excluded from scoring.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/alert-routing-label-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and replay result

The known set has four observations: one alert loss and three routing label
changes/removals. The replay matches 4 TP, 0 FP, and 0 FN. Precision is
`4 / (4 + 0) = 1` (denominator 4); recall is `4 / (4 + 0) = 1` (denominator 4).
Two complete cases with no expected observations are listed as clean controls,
and one case with unavailable evidence is excluded. Perturbing the expected
label key yields 0 TP, 1 FP, and 1 FN, showing that the one-to-one scorer counts
both an extra and a miss.

The evidence ceiling remains `static_tool`: the replay uses caller-normalized
fictional declarations. It does not parse Prometheus rules, evaluate PromQL,
prove inventory provenance or completeness, establish alert firing, or verify
receiver routing and notification delivery. These counts measure only this
local replay; they do not establish production behavior or model quality.
