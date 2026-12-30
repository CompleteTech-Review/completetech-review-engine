# dbt model classification loss

`compareDbtModelClassificationLoss` compares two caller-normalized dbt model
inventories by exact `unique_id`. Each record supplies the package name, model
name, alias, a model-level classification label list with an explicit
`complete` flag, and column names mapped to their annotation labels. These are
already extracted metadata; the helper does not parse dbt manifests, project
files or SQL.

A retained model is eligible for a loss comparison only when classification
extraction is complete in both inventories and normalized column annotation
maps are unchanged. Labels are compared as sets, so ordering does not affect
the result. Lost labels and added replacement labels are emitted in separate
sorted arrays; neither list ranks labels. Alias changes are preserved as before
and after location metadata. Exact IDs keep models in separate packages
separate even when their names match. Removed models produce a diagnostic and
are not reported as classification losses. Duplicate IDs and malformed or
oversized inputs are rejected.

The inventory and label limits are 5,000 models per side, 100 model or column
labels per record, 128 characters per label and 20,000 total labels across both
inventories. Column annotation maps are limited to 5,000 columns per model.
Diagnostics are deterministic and identify unknown classification extraction,
changed column annotations, and removed models. All results carry the
`model_inferred` evidence ceiling: they describe supplied metadata only. The
caller is responsible for normalization, extraction completeness and the
meaning of labels. The helper does not infer labels from names, propagate tags
through lineage, inspect data, run tools, or make retention or deletion
recommendations. It is internal and offline and has no shared export or CI
claim.
