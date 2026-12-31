# dbt source freshness window ordering

`compareDbtSourceFreshnessOrder` compares caller-decoded effective `warn_after` and `error_after` thresholds for sources retained across base and head inventories. It matches the complete `source.<package>.<source_name>.<table_name>` identity, so same-named tables in separate packages remain independent.

The comparator normalizes positive integer `minute`, `hour`, and `day` thresholds to checked integer minutes, using the same fixed factors and safe-integer limits as `compareDbtSourceFreshness`. It reports `warning-window-collapsed` when a previously ordered warning threshold becomes equal to the error threshold, and `warning-window-reversed` when a previously ordered or equal pair becomes warning-greater-than-error. Equality and reversal have distinct finding codes. A window already equal or reversed at base is not newly reported. Changes to either threshold can cause a transition.

Each finding includes both source identity and normalized base/head durations and is labeled `model_inferred`. Missing effective threshold fields and caller-marked unresolved inheritance produce diagnostics and suppress ordering findings for that source. Explicitly disabled freshness on both sides is treated as no active window; if disabled and active configurations are compared, a diagnostic is emitted because there is no pair of thresholds to order on both sides.

## Input assumptions and limits

- The caller supplies the effective, resolved source freshness settings. Omitted settings are unavailable, `freshness_resolved: false` means inheritance is ambiguous, and `null` means freshness is explicitly disabled.
- Only retained sources are compared. Added and removed sources do not produce findings. Duplicate source IDs and malformed identities or thresholds are rejected.
- This internal helper does not parse dbt project files or resolve inheritance, set freshness targets, inspect actual data age, access warehouses, or run dbt freshness queries. No operational freshness result is established.
