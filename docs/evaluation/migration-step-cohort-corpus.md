# DataGuard migration step cohort corpus v1

`fixtures/evaluation/migration-step-cohort-corpus-v1/corpus.json` contains eight
fictional cases for the existing `assessDataGuardMigrationOutcomes` assessor. The
cases label findings separately from migration step observations. They cover equal
step names in distinct migration identities, unrelated findings, one step linked
to several findings, several steps linked to one finding, setup failure, a clean
run and an incomplete run. Two paired cases each contain two reproduced failures
but link the failures to different finding rosters.

The Vitest replay in
`packages/review/test/migration-step-cohort-corpus.test.ts` invokes the assessor
once for every case/finding pair. Labels and availability wording are checked
independently. Precision and recall count each case/finding identity once, so
multiple corroborating steps do not increase the score. The replay reports 10
true positives, zero false positives and zero misses (precision 1.00, recall
1.00). The paired cases each retain two failure observations while their promoted
finding sets differ. Setup failures, passing steps and skipped steps do not
promote findings; an incomplete snapshot preserves its availability suffix.

All observations and labels are synthetic, hand-authored examples for the
normalized assessor input. This corpus does not execute SQL or migrations, ingest
or authenticate CI reports, verify finding-to-step links, deploy anything, measure
model performance, or establish a quality floor. The trusted adapter, live
execution and ingestion, deployment, broader quality evaluation and any floor
remain outside this task.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/review exec vitest run test/migration-step-cohort-corpus.test.ts --maxWorkers=1
```
