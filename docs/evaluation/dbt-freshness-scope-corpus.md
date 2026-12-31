# dbt freshness filter scope corpus v1

`dbt-freshness-scope-corpus-v1` replays
`compareDbtSourceFreshnessFilters` (`1.0.0`) on synthetic pairs of decoded source
inventories. Active checks retain the same effective threshold on both sides.
Cases cover filter introduction, removal and replacement, unchanged resolved
inheritance, a disabled check, unavailable effective metadata, and a corrected
synthetic head revision. Two packages contain a source with the same short name;
expected labels use the complete package qualified `source_id` and finding code,
which records the direction of change.

Filter identities are opaque synthetic placeholders. No SQL text is present or
interpreted, and a filter change is not evidence that freshness improved. The
test reverses source order in every pair and confirms findings and diagnostics
stay identical.

Findings are matched one to one against exact `(code, source_id)` labels. Across
the five cases, local finding precision is 5/5 = 1.00 and recall is 5/5 = 1.00.
Unavailable and inactive comparisons are scored separately as diagnostics: 3/3
precision and 3/3 recall. A direction error in the two package collision case
scores 1 true positive, 1 false positive and 1 miss (precision 1/2, recall 1/2),
showing that a shared short source name cannot satisfy a label for another
package or direction.

## Local replay

From the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/dbt-freshness-scope-corpus.test.ts --maxWorkers=1
```

This is an offline fixture score for the comparator only. It does not parse dbt
projects, evaluate SQL or establish real source freshness. Unavailable cases do
not enter finding precision or recall. It sets no release threshold and does not
evaluate external repositories or live GitHub reviews.
