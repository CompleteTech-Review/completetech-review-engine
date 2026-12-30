# Offline Helm validation regression evidence

`compareHelmValidationRegressions` compares two outputs of
`projectHelmRenderInventory`. The chart names and explicit render context keys
must match. Chart versions and render revisions may differ; each inventory
projection binds its normalized kubeconform report to its own chart version and
render revision.

Resources match by API version, kind, name and optional namespace. Template path
and document index are source coordinates only, so moving a retained resource
does not break the comparison. A resource that was `valid` and becomes `invalid`
is an invalidation. A previously `valid` resource whose result becomes `unknown`
(including an absent report), `skipped` or `unsupported-schema` is a loss of
validation coverage. Other status changes, including unchanged failures, are not
reported as regressions. Results retain both source coordinates, statuses and
schema versions when the projections provide them.

Failed or incomplete renders and different render contexts produce diagnostics
without regression findings. Duplicate resource identities make the comparison
ambiguous and likewise produce no findings. A conflicting normalized report for
a matched resource is diagnosed as an ambiguous validation result and omitted
from the findings. Different chart names and malformed normalized input are
rejected.

All results are capped at `static_tool`. This is an offline comparison of
caller-normalized projections; it does not run Helm or kubeconform, authenticate
chart or render inputs, establish tool execution, inspect raw manifests or
schemas, or describe deployed or cluster state. The caller must choose context
keys that cover all render inputs relevant to comparability. The comparison
cannot establish why coverage changed or whether a schema version is correct.
Deleted-resource reporting and duplicate detection across templates remain
separate concerns.
