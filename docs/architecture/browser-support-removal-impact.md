# Browser support removal impact

`findBrowserSupportRemovalImpact` compares caller-normalized feature usage snapshots, explicit before and after target sets, and two pinned support tables. It reports unsupported after-state cells caused by a target newly present after the change or by a revised table on a shared target. Removed targets do not create losses. Target tuples use exact browser and version strings, and duplicate or reordered target entries do not change the comparison.

Usage IDs must be unique within each snapshot. IDs and feature names identify the same source usage across snapshots; output locations come from the after snapshot. Only after-state usages are evaluated. The caller must provide complete inventories and bind each inventory, resolved target set, and table revision to trusted inputs.

Each after-state cell is evaluated with `checkBrowserSupport`. Unsupported cells on newly added targets are attributed to `new-target`. For shared targets, a cell is attributed to `table-revision` only when its before-table result was known and not unsupported and its after-table result is unsupported. A missing or unknown prior cell remains unknown. Partial results, including support flags, remain partial; missing or conflicting entries and missing table provenance remain unknown.

Input is bounded by `checkBrowserSupport`: at most 1,000 usages, 1,000 target tuples per side, 1,000 entries per table, and 10,000 usage/target result pairs per check. Results retain both table revisions, source coordinates and the `static_tool` evidence level. The helper does not resolve targets, fetch data, execute browsers, or authenticate provenance.
