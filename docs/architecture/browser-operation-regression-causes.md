# Browser operation regression causes

`analyzeBrowserOperationRegressionCauses` compares retained compound UI operations
using `checkBrowserCompoundFeatureSupport`. Callers provide the base and head
operation requirements, their pinned support tables, and one shared set of exact
browser/version targets. Both sides must contain the same unique operation IDs;
results are sorted by ID and target identity, so input ordering does not affect
matching.

For each retained operation and target, the analyzer evaluates four combinations:
base requirements with the base table, head requirements with the base table,
base requirements with the head table, and head requirements with the head table.
The first and last are the observed endpoints. The middle results isolate the
requirements change and table change while holding the other input fixed.

A regression is confirmed when base is supported and head is incompatible. It is
attributed to `requirements` or `table` when only that isolated change makes the
operation incompatible, to `independent` when each change does so on its own, and
to `interaction` when neither isolated change does so but the combined head does.
When head or either isolated comparison is unknown, the cause is `uncertain`.
Missing entries, conflicting rows, partial/flagged support and unknown table rows
therefore cannot silently become confirmed causal claims. If base was not supported,
or head remains supported, the result is `no-regression` with cause `none`.

The result records all four statuses and both table revision strings. Its evidence
ceiling is `static_tool`; it preserves the compound checker's static evidence
boundary. The comparisons are bounded to 1,000 operations and targets and 10,000
requirement/target comparison units across four evaluations. The helper consumes
caller-normalized data only: it performs no Browserslist resolution or download,
opens no browser, and does not infer usage weights. Callers remain responsible for
binding requirements, targets, and table contents and revisions to trusted sources.
No live compatibility or freshness is established.
