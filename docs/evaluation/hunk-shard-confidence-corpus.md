# TestPilot hunk and shard confidence corpus

`fixtures/evaluation/hunk-shard-confidence-v1/corpus.json` contains independently labeled synthetic cases for the interaction between diff hunks and normalized per-test shard coverage. The Vitest corpus test calls both production helpers, then scores `(path, hunk ID, test ID)` memberships with exact one-to-one matching. Precision and recall are asserted at 1.00; the clean no-coverage case must have zero false positives. It also checks the exact changed-line labels that have only incomplete-test evidence and reconciles changed and covered totals between helpers and original hunk boundaries.

The seeded case has adjacent hunks whose covered line ranges coalesce, matching line numbers in two files, an incomplete test, a duplicate delivery of one shard, and a late shard that completes another test while reporting only zero hits. Duplicate delivery counts once. Removing the late shard preserves covered-line count but moves covered lines into the incomplete-only category. A head mismatch is asserted separately from a valid hunk with zero coverage.

Matching uses exact path, hunk ID, and test ID tuples, counted at most once on each side. Per-hunk attribution takes the union of covered lines from each test and intersects that union with the original hunk boundaries. Confidence is line based: a covered line is complete-test-covered when any contributing test has all expected shards, and incomplete-only otherwise. Zero-hit and uninstrumented lines are not positive coverage. Same line numbers in different paths are distinct observations.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/hunk-shard-confidence-corpus.test.ts --maxWorkers=1
```

These scores apply only to this synthetic corpus and the internal offline helpers. They do not establish trusted provenance, actual test outcomes, CI policy, runtime integration, or live GitHub behavior. The corpus does not set or change an owner-approved evaluation floor.
