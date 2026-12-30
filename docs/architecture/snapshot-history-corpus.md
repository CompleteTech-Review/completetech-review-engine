# dbt snapshot deletion history corpus v1

The versioned synthetic corpus at `fixtures/evaluation/snapshot-history-corpus-v1/corpus.json` replays the existing offline `reviewDbtSnapshotDeletionCoverage` review. It covers absent deletion paths, current row cleanup without historical cleanup, complete history coverage, no current coverage, conflicting records, repeated equivalent observations at distinct source coordinates, package-qualified matching for identical short names, and incomplete or unavailable history evidence.

Each expected label is the exact pair of dbt `unique_id` and assessment status. The replay matches these pairs one to one, so an assessment is counted once per logical requirement even when equivalent observations carry multiple source locations. Definite gaps (`missing-path`, `current-only`, `no-current-coverage`), conflicting records, and unavailable evidence (`unknown-history`, `unknown-evidence`) are reported as separate categories. The measured cases currently produce precision 1.0 and recall 1.0; the deliberately incorrect status label fails the matcher. Repeated observations retain both source coordinates in stable file and line order, and reversing input order leaves assessments unchanged.

Run the local replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/snapshot-history-corpus.test.ts --maxWorkers=1
```

The cases are synthetic and run offline. They neither connect to a warehouse nor execute deletions. The result only measures the supplied labels against the current normalized evidence review; it does not establish real data coverage or external corpus quality. External corpora, thresholds, and release gates are outside this corpus version.
