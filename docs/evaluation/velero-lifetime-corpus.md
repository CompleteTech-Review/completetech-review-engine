# RecoveryGuard Velero lifetime corpus v1

The synthetic corpus at
`fixtures/evaluation/velero-lifetime-corpus-v1/corpus.json` exercises
`reviewVeleroRetentionObjectives` against explicit recovery objectives. Expected
observations are hand-authored in the fixture, independently of replay output.
Labels bind stable case IDs to namespace, schedule name, status, normalized
declared and required seconds, source coordinates, and uncertainty reasons.

The cases cover a shortfall alongside a same-named schedule in another namespace,
equivalent hour and day declarations, a repaired declaration, conflicting
declarations, unresolved lifetime, a missing default, and incomplete inventory.
All assessments remain capped at `model_inferred`.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/velero-lifetime-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring

The test matches labels one to one by case ID, namespace, name, status, normalized
durations, source coordinates, and sorted uncertainty reasons. Duplicate actual
observations cannot consume one expected label twice. It reports precision and
recall with explicit denominators and verifies that changing a normalized duration
creates one false positive and one false negative. The current synthetic corpus
has 8 true positives, 0 false positives, and 0 false negatives (precision `8/8`,
recall `8/8`).

## Scope and limitations

These cases compare synthetic, caller-normalized declarations with caller-supplied
objectives. They do not show that backups ran, that backup data exists, or that
data was restored. They do not validate live Velero configuration, infer defaults,
or set a production evaluation threshold. Production code, external datasets, and
release thresholds are unchanged.
