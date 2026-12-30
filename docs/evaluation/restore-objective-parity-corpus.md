# Restore objective parity corpus v1

`fixtures/evaluation/restore-objective-parity-corpus-v1/corpus.json` contains
nine labeled synthetic drills, each replayed independently through
`normalizeRestoreDrillTimepoints` and `normalizeRestoreObjectiveEvidence`. The
same RTO (300,000 ms) and RPO (60,000 ms), finding fingerprint, target and
scope are used in both representations. Labels are stored with their case and
finding identity before replay.

The cases cover exact equality, an RTO miss of one millisecond with RPO at
equality, zero data loss, equivalent timestamp timezone offsets, an aborted
drill, missing isolation evidence, unavailable measurements, and a clean
control. The test compares each projection's RTO and RPO outcome against the
hand-authored label and checks whether the finding is reproduced. Missing
measurements stay unavailable; they are not converted to zero.

## Measured results

Scoring is one-to-one at the labeled case and finding level. There is one
supported finding label (`rto-one-millisecond-miss`) and eight unsupported
labels.

| Projection           |  TP |  FP |  FN |  Precision |     Recall |
| -------------------- | --: | --: | --: | ---------: | ---------: |
| Timestamp timepoints |   1 |   0 |   0 | 1/1 = 1.00 | 1/1 = 1.00 |
| Measured durations   |   1 |   1 |   0 | 1/2 = 0.50 | 1/1 = 1.00 |

Both projections agree on objective comparison for all cases, including the
timezone-offset case and unavailable measurements. The duration projection has
no isolation-attestation input, so it reproduces the deliberately unsupported
`missing-isolation-evidence` case. The timestamp projection checks the
attestation and does not reproduce it. This difference is visible in measured
precision and is a contract limitation, not evidence that either synthetic
projection was exercised against a real recovery.

## Scope

These results come only from synthetic inputs in this repository. No restore
drill ran, no recovery objective was selected by this corpus, and these scores
do not represent real recovery evidence or establish a model quality floor.
Objective selection, authenticated evidence intake, and any policy decision
about evaluation floors remain with their respective owners.

Run the focused test from the repository root:

```sh
pnpm --filter @ctr/review exec vitest run test/restore-objective-parity-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```
