# Backup destination matrix corpus v1

`fixtures/evaluation/backup-destination-matrix-corpus-v1/corpus.json` holds
fictional normalized observations for `reviewBackupDestinationCoverage`. Each
case independently labels the complete host/path and required repository status
matrix, then labels confirmed gaps by host, path, and opaque repository ID.
Cases cover literal exclusion overlaps across destinations, disabled-only jobs,
an unrelated host with the same path, absent destinations alongside a covered
repository, a restored enabled job, multiple fully covered sources, and
incomplete inventory with an unknown job. Required source host and path are
repeated across distinct repository identities so a matching path on another
host cannot count as coverage.

The Vitest test requires the exact version 1 case ID set, checks every aggregate
and per-destination status including `unknown`, and matches confirmed gap labels
one to one. `unknown` cases are counted as unavailable and omitted from metric
denominators. The constructed fixture has 6 true positives, 0 false positives,
and 0 misses (precision `1.0`, recall `1.0`); its one incomplete case is
unavailable. Replacing one observation with an incorrect host label yields 5
true positives, 1 false positive, and 1 miss (precision and recall `5/6`).

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/backup-destination-matrix-corpus.test.ts --maxWorkers=1
```

These scores measure only this fictional fixture against the offline
configuration comparison. They do not establish backup contents, retention,
backup execution, snapshot integrity, successful restores, model quality, a
quality floor, or CI policy. The output remains `model_inferred`.
