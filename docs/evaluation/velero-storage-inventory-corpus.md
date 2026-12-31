# Velero storage inventory corpus v1

This offline corpus replays `reviewVeleroStorageCoverage` against fixed normalized
inputs and independently written assessment labels. The seeded revision `r17`
omits `team-a/archive` while preserving the namesake `team-b/archive`; the
`team-a/nightly` schedule is paused and must be reported missing with its exact
namespace and location. Corrected revision `r18` restores both locations. The
independent clean revision `r31` uses separate fixed identities.

Partial discovery, unavailable inventory, and an inventory revision mismatch each
produce an unknown assessment. These cases are checked directly and excluded from
the precision and recall denominators, so uncertainty cannot add measured successes
or failures. Labels are consumed one to one; the evidence test perturbs a schedule
label and duplicates observations to verify that mismatches and reuse are counted.

Replay from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/velero-storage-inventory-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The three scoreable revisions contain five labeled assessments. Local replay
produced 5 true positives, 0 false positives, and 0 false negatives (precision
5/5 = 1; recall 5/5 = 1). Three cases are unscored: partial discovery, unavailable
inventory, and revision mismatch. An empty scored denominator reports precision and
recall as unavailable. These measurements apply only to this synthetic corpus and
the existing offline helper; they do not establish backups, storage access,
recoverability, or production quality. No quality floor or CI policy is changed.
