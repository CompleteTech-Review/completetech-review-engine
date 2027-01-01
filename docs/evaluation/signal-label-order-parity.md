# SignalWatch label-order parity

`assessSignalComparisonSeriesForTenant` keys each series by metric name and its
complete label map. Previously, `seriesKey` sorted label names with
`localeCompare`, which treats distinct Unicode spellings such as composed
`é` (`U+00E9`) and decomposed `é` (`U+0065 U+0301`) as equal. Because array
sorting is stable, the resulting key depended on label insertion order whenever
both spellings appeared in the same map.

Label names are now sorted with deterministic exact code-unit ordering
(`a < b ? -1 : a > b ? 1 : 0`). Distinct spellings and their values remain
separate, so swapped values, omitted labels, or a single composed versus
decomposed spelling still fail to match.

To avoid repeatedly sorting and scanning every series on each association, the
adapter now builds a per-comparison `Set<string>` index of verified series keys
while validating unique comparison IDs. Evidence eligibility, cross-tenant and
scope checks, duplicate comparison ID rejection, card and summary messages, and
omission of metric names and label values from returned results are unchanged.

This remains an offline internal adapter for normalized comparison records.
Customer CI integration, live telemetry ingestion, and owner approval of fields
permitted to leave customer CI remain open.
