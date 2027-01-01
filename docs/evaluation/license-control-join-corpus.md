# License control coverage join corpus v1

The fixed synthetic cases in
`fixtures/evaluation/license-control-join-corpus-v1/` exercise the offline
composition of ScanCode inventory observations and versioned policy control
observations. `seeded.json` has two versions of `orbit-core`, with an explicit
mapping for version 1 and no policy observation for version 2; it also has an
unrelated package whose outcome has no explicit control mapping. The corrected
revision adds the missing version 2 observation. The independent clean revision
has observations for all three package versions. Snapshot IDs are fixed and
distinct across revisions.

The evidence test replays each fixture through the existing inventory, mapping,
and coverage projectors. It matches projected coverage gaps to independently
written labels by exact package name and version, one to one. It also checks
stale snapshot rejection, permutation stability, and a perturbed label that must
produce a miss and an extra. Scan status, mapping status, rule outcome, and
coverage status remain separate. An unknown scan identifier does not erase a
policy gap, and an unmapped outcome is counted as unscored rather than treated
as a policy failure.

From the repository root, with Node 24 and dependencies installed, replay with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/license-control-join-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The local labeled replay has 1 true positive, 0 false positives, and 0 false
negatives: precision 1.00 and recall 1.00. It reports 2 unscored cases, both
unmapped policy observations. The corrected and independent clean revisions
have no labeled or projected coverage gaps.

These counts describe only this small synthetic corpus. They do not evaluate an
agent, interpret licenses, execute a scanner or policy, choose policy, establish
real-world accuracy, or set a quality floor. A corpus decision or CI threshold
remains outside this evaluation.
