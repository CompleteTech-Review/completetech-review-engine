# Ruff CleanCode two-revision delta replay

`ruff-pack-delta-replay.test.ts` sends synthetic SARIF bytes from recording
`runToolPackReport` executor and ingestion ports into
`normalizeRuffChangeEvidence`, then supplies those normalized reports to
`compareRuffDiagnosticRegressions`. The base warning in `src/old.py` maps to a
surviving warning in renamed `src/new.py`; the head also contains a second
`C901` occurrence on changed line 30, while a base `F401` warning is resolved.
Trusted Ruff version, Tier 0, execution state, config digest, and explicit
1-to-1 path/line correspondence are supplied independently.

The labeled synthetic finding `synthetic-renamed-file-second-occurrence` is
scored by exact `(ruleId, path, startLine)` one-to-one matching. Its expected
changed-line finding yields local precision 1.0 and recall 1.0. The wrong-location
control predicts line 31 instead of line 30 and yields one false positive and
one false negative (precision 0.0, recall 0.0). These local metrics describe
only this synthetic case; partial reports are kept separate as inconclusive
rather than included in the precision or recall denominator. A changed config
digest is also inconclusive, and rejected normalization has no report to pass
to the comparator.

Replay command:

```sh
pnpm --filter @ctr/evidence exec vitest run test/ruff-pack-delta-replay.test.ts --maxWorkers=1
```

This replay does not invoke Ruff. The recorded executor, trusted provenance,
line mapping, labels, and config digest are test fixtures, so it does not prove
live sandbox execution, authoritative provenance, production ingestion,
external CleanCode evaluation, an evaluation floor, or a release gate. External
evals, floors, and release gates remain untouched.
