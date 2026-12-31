# Offline Helm environment source retarget detection

`detectHelmEnvSourceRetargets` compares two normalized Helm environment render
snapshots. It delegates snapshot validation and render comparability to
`checkHelmEnvReferences`, requiring matching render context, complete renders,
and authoritative inventories before comparing bindings.

The detector matches `valueFrom` entries using workload API version, kind,
namespace and name, plus container name and environment variable name. Container
ordering does not affect matching. Each target is resolved only against the
ConfigMap or Secret metadata in its own render, including namespace and key
membership. A finding is returned only when both sides resolve and target kind,
name, or key changed. Findings include both workload template locations and
reference identities (kind, namespace, object name and key); values are never
included.

Duplicate variables are ambiguous. Unmatched variables and references whose
target or key does not resolve are uncertain and do not produce retarget
findings. Incomplete, failed, non-authoritative, or incomparable render pairs
also produce uncertainty. This check is offline, performs no cluster calls, and
does not change the existing missing-reference results.

Results are capped at `static_tool`. The check cannot establish live cluster
state or prove that render metadata came from an authenticated source.
