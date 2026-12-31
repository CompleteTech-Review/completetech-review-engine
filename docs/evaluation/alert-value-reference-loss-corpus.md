# Prometheus alert value reference loss corpus v1

The fictional inventories in `fixtures/evaluation/alert-value-reference-loss-corpus-v1/corpus.json`
exercise `comparePrometheusAlertTemplateValues` offline. In `rules/harbor.yml`,
the `tides` group’s `HighWater` alert keeps two explicit references as its
`summary` loses one to `description`. A station label and literal `$value`
remain in the summary. Other rules differ by file, group or alert. The reverse
case moves both copies out of `description` and produces one loss. Keeping one
copy or exchanging only labels and dollar text produces no loss.

The replay matches each diagnostic once by case, code, file, group, alert,
annotation and both locations. Across two positive and two clean cases it
measured 2 true positives, 0 extras and 0 misses. Precision and recall were
both 2/2 (1.00). Changing just the first expected annotation to `description`
gave 1 match, 1 extra and 1 miss, reducing both scores to 1/2 (0.50).

Two separate cases with unsupported parts before or after stayed inconclusive
and contributed to neither score. The replay checks every case for raw template
text in serialized diagnostics. These results cover only normalized static
inputs. They establish no SignalWatch quality floor or release gate.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/alert-value-reference-loss-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
