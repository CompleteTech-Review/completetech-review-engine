# Workflow route graph connectivity

`POST /workflow-versions/validate` validates workflow document structure and graph
connectivity with `WorkflowDocumentSchema` before reading any tenant policy
snapshot. When connectivity fails, the endpoint returns HTTP `200` with
`valid: false`, `graphValid: false`, `complete: false`, and `invalid_document`
diagnostics at path `["nodes"]`, and it skips calling `workflowPolicyReader.read`.

## Connectivity checks vs. complete validation

Graph connectivity and complete workflow validation are separate layers:

| Layer               | Checked by `POST /workflow-versions/validate`? | Outcome when it passes                                                                                                                                                     |
| ------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Graph connectivity  | Yes (`WorkflowDocumentSchema`)                 | `graphValid: true`; allows the route to query `workflowPolicyReader` when configured.                                                                                      |
| Complete validation | No (unresolved policies remain unavailable)    | `valid: false`, `complete: false`; `tier_mappings_unavailable`, `independence_unavailable`, `permissions_unavailable`, and `budget_policy_unavailable` remain in `errors`. |

Passing graph connectivity (`graphValid: true`) never certifies a workflow for
activation. Reordering nodes in the `nodes` array does not affect connectivity
because the validator resolves edges by node `id` and `dependsOn`.

## Covered graph mutations

The route test suite in `apps/api/test/workflow-route-connectivity.test.ts`
exercises these mutations starting from the committed example graphs in
`docs/examples/`:

- **Detached branch** (`workflow-document-v1.json`): redirecting `agreement`
  from `["model-b", "correctness"]` to `["model-b", "parallel"]` leaves
  `correctness` disconnected from `end` (`Every node must contribute to the finish node`).
- **Cycle reaching finish** (`workflow-fast-v1.json`): redirecting `route` from
  `["start"]` to `["finish"]` creates `route -> finish -> targeted-review -> route`
  (`Workflow dependencies must be acyclic`).
- **Extra root** (`workflow-fast-v1.json`): clearing `route.dependsOn` to `[]`
  creates a second root alongside `start` (`Only the trigger may have no dependencies`).
- **Unknown reference** (`workflow-balanced-v1.json`): redirecting `finish` from
  `["verify"]` to `["missing-node"]` references a nonexistent node
  (`Unknown or self dependency on finish`).
- **Node downstream of finish** (`workflow-document-v1.json`): redirecting only
  `publish` to `["end"]` creates a cycle reaching `end`
  (`Workflow dependencies must be acyclic`); redirecting `end` to `["human"]`
  as well places `publish` strictly downstream of `end` without a cycle
  (`Every node must contribute to the finish node`).

Each invalid case verifies that `graphValid` stays `false`, the specific
`invalid_document` diagnostic survives the HTTP boundary, and
`workflowPolicyReader.read` is not called. Reconnecting the redirected edge and
reordering the `nodes` array restores `graphValid: true` while leaving `valid`
and `complete` `false` due to unresolved policy checks.
