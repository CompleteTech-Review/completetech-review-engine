# Workflow model availability

`POST /workflow-versions/validate` may receive `availableModelTurns` on its
trusted tenant policy snapshot. A present array is a complete inventory of
available pinned turns; `[]` confirms that none are available. Each entry names
the exact `provider`, `model` and `modelRevision` tuple. Every `model_turn` node
is compared against that tuple, and a missing tuple produces a
`model_turn_unavailable` diagnostic at the node's `config` path. Equal model
names on different providers, and equal provider/model pairs with different
revisions, do not match.

An absent inventory means availability evidence is unknown. A malformed
inventory, duplicate tuple, reader failure or snapshot for another tenant is
also unavailable and does not produce per-node availability conclusions. The
existing `tier_mappings_unavailable` and `independence_unavailable` diagnostics
remain because this inventory does not establish effective tier assignments or
reviewer independence. The endpoint remains incomplete and cannot approve
activation or execution.

The endpoint calls the existing policy reader only after
`WorkflowDocumentSchema` accepts the document and graph, including continued
turn predecessor checks. Route authorization and tenant binding remain the
existing `workflow_validate` boundary. This contract is offline: it performs no
registry connection, activation, or provider call, and the workflow document
cannot supply its own availability evidence. A trusted server integration must
obtain a current, complete inventory independently. Until then availability
remains unavailable.
