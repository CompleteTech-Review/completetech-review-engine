# Offline Helm resource loss comparison

`compareHelmResourceLoss` compares two outputs already accepted by
`projectHelmRenderInventory`. Both inventories must refer to the same chart name
and must provide the same explicit render context key. Chart versions and render
revisions may differ; each projection independently binds its normalized
validation report to its own chart version and render revision.

Resource identity uses the existing manifest convention: API version, kind, name
and optional namespace. Template path and document index are source coordinates,
not identity, so moving a retained resource between templates or document indexes
does not report it as absent. A loss contains the prior resource identity and its
original template path and document index. Duplicate identities within either
inventory are rejected because their matching would be ambiguous.

Losses are produced only when both renders are complete. Failed or incomplete
renders yield no losses and a fixed `render-unavailable` diagnostic. Different
render context keys also yield no losses and a fixed
`incomparable-render-context` diagnostic. Different chart names are invalid input.
Every diagnostic and loss is capped at `static_tool` and describes only the
caller-supplied render inventories. This offline comparison does not run Helm,
authenticate inputs, inspect a cluster, infer deployed state, or establish that a
render occurred. The caller is responsible for choosing context keys that cover
all render inputs relevant to comparability.
