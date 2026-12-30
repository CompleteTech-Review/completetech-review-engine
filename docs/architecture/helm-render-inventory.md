# Offline Helm render inventory evidence

`projectHelmRenderInventory` binds caller-normalized kubeconform results to a
trusted chart name and version and a render revision. The validation envelope must
carry the same chart identity and revision. A mismatch is rejected before resource
matching, so results from another chart or render cannot be attached to this
inventory.

The caller supplies each template's repository-relative source path and the
identities of its rendered resource documents. Document indexes are retained so
multiple resources emitted by one template stay distinct. Resource matching then
delegates to `projectManifestValidation`, including its exact identity matching,
unknown status for missing coverage, schema status handling and conflict diagnostics.
Two different resource identities claiming one template document are rejected.
Results retain a source reference containing only the template path and document
index.

Render completeness is reported independently as `complete`, `incomplete` or
`failed`; a failed or incomplete render is not presented as a schema failure or as
successful validation. Projected resource outcomes carry only the `static_tool`
evidence level. The helper does not establish that Helm or kubeconform ran, verify
the trusted chart identity, authenticate a revision, execute a chart, contact a
cluster, or inspect raw manifest bodies. Those inputs and execution claims remain
the responsibility of the caller and runtime integration.

Input is bounded to 10,000 templates, 10,000 documents and the existing validator's
10,000 normalized report entries. Paths and resource identities use the validator's
restricted formats and size limits. The projection returns only normalized chart
identity, revision, completeness, resource outcomes, diagnostics and source
references; arbitrary caller fields and rendered bodies are not copied.
