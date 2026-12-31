# Offline Helm Service port retarget checks

`findHelmServicePortRetargets` compares two caller-normalized Helm render
revisions (`before` and `after`) to detect when a rendered `v1` Service still
selects the same workload set and exposes the same named port and protocol, but
now routes to a different declared numeric container port.

## Matching and resolution

- Services are matched across revisions by `apiVersion`, `kind` (`Service`),
  `name`, explicit `namespace`, port `name`, and `protocol` (defaulting to
  `TCP` when omitted). An omitted namespace remains distinct from every explicit
  namespace. Unnamed Service ports are ignored.
- Each Service matches workload documents (`Deployment`, `StatefulSet`,
  `DaemonSet`, `ReplicaSet`) in the same namespace whose `podLabels` contain all
  key/value pairs from a non-empty Service `selector`.
- Explicit numeric `targetPort` values must match a declared container port with
  the same protocol in every selected workload. Named `targetPort` values are
  resolved by matching port `name` and `protocol` across each selected
  workload's containers.
- A `service-port-retargeted` finding is emitted in `findings` only when both
  renders are complete, the selector and selected workload identities are
  unchanged, every selected workload resolves unambiguously to one declared
  numeric port in each revision, and the resolved before and after port numbers
  differ. Each finding includes the original target values, the resolved numeric
  container ports, and the template paths and document indices for the Service
  and every selected workload.
- Equivalent changes (such as switching a named `targetPort` to the numeric port
  it already resolved to, or vice versa) produce no finding.

## Non-proven cases

The following conditions are kept separate from proven retargeting and placed
in `unproven` (or `diagnostics` for incomplete renders):

- **Incomplete or failed renders**: return `status: 'inconclusive'` with empty
  `findings` and a `render-unavailable` diagnostic.
- **Unmatched revisions**: a Service identity, named port, or protocol present
  in only one revision (`unmatched-revision`).
- **Selector churn**: a changed Service selector or a changed set of selected
  workload identities (`selector-churn`).
- **Missing containers**: a selected workload with omitted or empty container
  inventory (`missing-containers`).
- **Conflicting named ports**: a selected pod whose containers declare more than
  one distinct numeric port for the same name and protocol
  (`conflicting-named-ports`).
- **Missing target ports**: a numeric or named target with no matching declared
  container port and protocol in a selected pod (`missing-target-port`).
- **Mixed rollouts**: selected workloads in the same revision resolving to
  different numeric container ports (`mixed-target-ports`).
- **Empty selector / no selected workloads**: `empty-selector` and
  `no-selected-workloads`.

## Bounds and static evidence limits

Inputs are bounded to 10,000 templates, documents, Service ports, containers,
container ports, and label entries per object, and 100,000 selector/workload
comparisons. Paths and identifiers are validated; duplicate source locations,
duplicate resource identities, duplicate named Service ports per protocol,
duplicate container names, and out-of-range port numbers are rejected.

All outputs carry `evidenceCeiling: 'static_tool'` under
`helm-service-port-retarget/v1`. This helper performs static analysis of
caller-normalized render data only: it does not execute Helm or render charts,
query a live cluster or Endpoints/EndpointSlices, inspect kube-proxy or CNI
routing, or assume what processes actually listen on a port inside a container.
Completeness and truthfulness of the normalized inventories remain caller
responsibilities.
