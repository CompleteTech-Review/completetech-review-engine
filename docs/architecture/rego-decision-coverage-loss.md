# Rego decision coverage loss

`compareRegoDecisionCoverage` compares two supplied, normalized Rego decision runs. The caller supplies both pinned bundle revisions, rule inventories, decision records and mapping revisions. Comparison is unavailable when bundle revisions, ASVS mapping revisions or mapping table versions differ, or when the rule inventories differ. Inventory order does not affect comparability.

For each inventory rule, the helper uses `bridgeRegoDecisionObservations` to apply the existing duplicate and attribution rules. A prior `clear` or `violation` becoming `undefined`, `missing`, `failed`, `conflicting` or `unattributable` is reported as lost coverage. A prior violation becoming `clear` is reported separately and is not counted as lost coverage. A retained violation produces neither change.

Results contain normalized rule IDs and normalized repository relative locations only. They do not contain mapped control IDs, raw messages, policy source, input data or compliance verdicts. Evidence remains `model_inferred`. This offline comparison does not execute OPA, select a policy bundle or establish policy effectiveness.
