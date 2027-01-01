# dbt incremental watermark projection

`compareDbtIncrementalWatermark` compares caller-decoded inventories by exact
dbt `uniqueId`. It reports a retained model only when it is incremental on both
sides, both inventories are complete, and both its projected-column and
watermark-reference inventories are complete. A trusted normalized source-side
reference resolved to the model itself is considered previously resolvable when
its named column was projected before. If that exact column is absent after the
change, the result identifies the model, column, and reference location. A
column rename therefore appears as the prior name being removed; no rename
mapping is inferred.

References to another model are not self-references. Reads of the existing
target relation are explicitly tagged `existing_target` and are not confused
with source-side references, even when they resolve to the same model ID.
Duplicate model IDs or projected column names, malformed locations, invalid
identifiers, and oversized inputs are rejected. Incomplete inventories,
dynamic or otherwise incomplete column inventories, incomplete watermark
metadata, and untrusted references produce deterministic diagnostics and
suppress findings where comparison is not justified. Models absent from the
after inventory or no longer incremental are not retained incremental models
for this comparison.

Inputs are bounded to 5,000 models per inventory, 20,000 projected columns and
20,000 watermark references across both inventories, 512 characters per model
ID or column name, 1,024 characters per reference path, and 128 characters per
materialization name. Results carry validator version `1.0.0` and
`model_inferred` evidence. This helper does not parse SQL, establish dbt
resolution itself, connect to a warehouse, inspect runtime data, or claim that
an incremental run or test occurred. Callers must provide trustworthy
normalized references and complete inventories; runtime behavior remains
unproven.
