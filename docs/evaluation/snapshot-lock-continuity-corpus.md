# Snapshot lock continuity corpus v1

This local synthetic corpus replays five versioned PR snapshots through the
internal `compareLockProtectedSnapshotConsistency` entry point. Its independent
labels cover a composite read that loses uninterrupted protection while every
field remains locked, same-name lock reacquisition, a nested sequence whose
outer acquisition remains shared, actor and branch isolation with matching lock
names, and a changed read-site inventory reported as inconclusive. Finding and
inconclusive labels carry the PR case ID so a correct result attributed to a
different PR receives no credit.

The fixture follows the local replay-and-score pattern in
`fixtures/evaluation/access-first-baseline-v1/corpus.json` and its focused test.
Run the focused evaluation from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/snapshot-lock-continuity-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run produced 4 true positives, 0 false positives, and 0 false
negatives: precision 1.00 and recall 1.00. The test also moves one correct finding
to another PR and confirms the score becomes 3 true positives, 1 false positive,
and 1 false negative (precision and recall 0.75).

This measures exact output attribution for five caller-normalized synthetic
inventories only. The checker is model-inferred; this corpus does not inspect
source code, execute a race detector, prove a runtime race or validate real PRs.
It does not use the external evaluation corpus and does not set an owner-approved
quality floor or regression gate. External corpus evaluation and any floor or
gate decision remain open for the project owner.
