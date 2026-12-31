# Helm pod DNS policy fit comparison

`compareHelmPodDnsPolicies` compares two caller-normalized Helm renders for
retained workload pod templates that newly introduce `hostNetwork: true` while
still using an effective `dnsPolicy` of `ClusterFirst`.

Kubernetes treats an omitted `hostNetwork` as `false` and an omitted `dnsPolicy`
as `ClusterFirst`. When a pod enables host networking with `ClusterFirst`
(explicit or defaulted), kubelet falls back to the node DNS configuration rather
than using cluster DNS by default. This comparator reports only newly introduced
transitions into that combination:

- Retained workloads switching `hostNetwork` from `false` (or omitted) to `true`
  with `dnsPolicy` omitted or `ClusterFirst` are reported.
- Retained workloads keeping `hostNetwork: true` while changing `dnsPolicy` from
  `ClusterFirstWithHostNet`, `Default`, or `None` to `ClusterFirst` (or omitting
  it) are reported.
- Simultaneous changes to `hostNetwork: true` with `ClusterFirstWithHostNet`,
  `Default`, or `None` are not reported.
- Unchanged pre-existing `hostNetwork: true` with `ClusterFirst` combinations
  are not reported.
- Newly added or removed workloads are not compared.

Workloads are paired by namespace, kind, and name; template order and source
path do not affect pairing or result order. Duplicate workload identities on
either side produce deterministic `ambiguous-workload` diagnostics containing
namespace, kind, name, and sorted template coordinates, and suppress comparison
for that workload. Incomplete or failed renders return an inconclusive result
with `render-unavailable` diagnostics and no findings.

Inputs are bounded (`HELM_POD_DNS_POLICY_LIMIT`) and validated for safe relative
template paths, non-negative integer document indexes, unique
`(templatePath, documentIndex)` pairs, identifier syntax, boolean `hostNetwork`,
and supported `dnsPolicy` values. Findings and diagnostics carry `static_tool`
as their evidence ceiling.

This supported subset is an internal offline check over caller-normalized pod
template facts. It does not claim a name resolution outage, inspect host DNS
configuration, execute Helm or sandbox tools, change policy, or establish live
cluster integration.
