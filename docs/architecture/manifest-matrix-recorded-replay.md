# Recorded replay for two changed manifests

The [manifest regression matrix](../evaluation/manifest-regression-matrix.md)
requires a passing comparison and passing conformance for every changed key.
The [single-agent replay](../evaluation/recorded-gate-roundtrip.md) already
covers the handoff from recorded scoring. The two-agent suite checks that a
good result for one key cannot mask a problem with the other.

Run the suite from the repository root after building the evaluation dependencies.

```sh
pnpm --filter @ctr/evaluation exec vitest run test/manifest-matrix-recorded-replay.test.ts --maxWorkers=1
```

## Evidence and bindings

Both agents use the same two synthetic files. One sets a valid retry count and
the other sets a negative count. Prompt fixtures vary the findings while the
files, heads and expectations stay fixed. Each baseline and candidate has a
distinct evaluation run ID. The recorded agent release stays constant within
each pair because precision comparison requires equal configuration digests.

| Key   | Recorded agent | Baseline manifest | Candidate manifest | Agent release |
| ----- | -------------- | ----------------- | ------------------ | ------------- |
| alpha | reviewer-a     | manifest-2        | manifest-3         | 1.0.0         |
| beta  | reviewer-b     | manifest-7        | manifest-9         | 4.1.0         |

The fixture uses `runMockReview` and `composeConsolidatedReview` to produce
the recordings. Before collecting each receipt, it computes the expected
receipt digest from the planned run and a direct `replayRecordedEvaluation`
of those recordings. The manifest plan supplies the expected versions and
candidate provenance. The matrix receives receipts from `runRecordedEvaluation`
with the recordings in reverse order. An in-memory store builds each receipt
from the runner's claim and finish data. Substituting a receipt leaves the
original binding intact.

## What the suite checks

Both accurate pairs score precision 1 and the matrix passes. Each change below
fails the matrix while the unaffected entry still passes. The suite reverses
each input collection independently and checks the complete ordered result.

| Change                                                       | Affected entry       |
| ------------------------------------------------------------ | -------------------- |
| Alpha also reports the clean file, reducing precision to 0.5 | `regressed`          |
| Alpha reports no findings, leaving precision undefined       | `not_comparable`     |
| Either pair is omitted                                       | `missing_evidence`   |
| Alpha fails conformance despite unchanged precision          | `conformance_failed` |
| Alpha receives beta's candidate or another valid alpha run   | `missing_evidence`   |

## Limits

The expected digest and the runner share the same scorer. The tests check
the handoff and known synthetic counts. They cannot authenticate provenance,
prove that a named specialist or live model ran, or verify PostgreSQL storage.
Conformance outcomes are supplied fixtures. The suite reads no live registry
and writes no manifests. The 0.01 tolerance applies only to this fixture.
Production thresholds, CI enforcement and a required check on `main` remain
owner decisions.
