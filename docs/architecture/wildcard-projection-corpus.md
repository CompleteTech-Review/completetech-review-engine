# Wildcard projection width corpus v1

`fixtures/evaluation/wildcard-projection-corpus-v1/corpus.json` is a versioned,
offline synthetic corpus for `compareLoopProjectionWidth`. It covers two widened
data sources at distinct sites in one stable function, with both sites moved to
new head lines; a query already using a wildcard; a single read; an unrelated
explicit projection narrowing; an incomplete snapshot; an unresolved dynamic
projection; and an incomplete field inventory. The fixture contains normalized
snapshots and field names only. It does not execute queries or measure performance.

Replay it with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/wildcard-projection-corpus.test.ts
```

The test requires exact fixture case coverage. Widening labels are matched one to
one by the stable `(functionIdentity, siteIdentity, dataSourceIdentity)` tuple.
Each positive label also independently checks the before location, after (head)
location, and sorted added fields. A deliberately incorrect data source label is
rejected by the same matcher. Incomplete snapshots and unresolved projections
are listed as unavailable; they cannot contribute a widening observation or
improve the measured score.

The local replay records **precision 1.00** and **recall 1.00** across the four
conclusive cases: two true positive site labels, zero false positives, and zero
false negatives. Three cases are unavailable due to incomplete snapshots or
projections. The already-wide, single-read, and narrowing cases are conclusive
negative cases. These results measure only this authored fixture against the
deterministic comparator. They do not establish real-world detector quality,
query cost, a performance threshold, or a release gate. External corpora,
thresholds, and release gates remain unchanged.
