# Helm Service selector broadening

`detectHelmServiceSelectorBroadening` compares caller-normalized rendered
Services and workload pod template labels across a before/after snapshot pair.
It uses the namespace, source location and resource identity conventions of
`helm-service-protocol-links`: omitted resource namespaces resolve to the
supplied `effectiveNamespace`, and only `Deployment`, `StatefulSet`,
`DaemonSet` and `ReplicaSet` observations (`apps/v1`) are accepted as workloads.

A `service-selector-broadened` finding is reported when a Service present in
both snapshots retains at least one previously matched workload template while
starting to match at least one additional workload template in the same
namespace. This covers both Service selector edits (such as removing a selector
key) and workload pod template label edits with an unchanged Service, as well as
newly added workload templates matching an existing selector.

Each finding includes the Service and workload source locations, the sorted
selector delta, retained workloads and newly matched workloads with their label
deltas (when the workload existed before). Output ordering is deterministic and
independent of input array order.

## Limits

- **No runtime or traffic claims.** Matching is purely static label equality
  between rendered templates. It does not assert anything about running pods,
  endpoints, EndpointSlices, readiness or live traffic routing.
- **Selectorless and ExternalName Services are skipped.** Services with an empty
  selector or `type: ExternalName` do not perform pod template selection in this
  check, even if selector keys are supplied.
- **Replaced matches and new Services are excluded.** When all prior matches are
  replaced or when a Service exists only in `after`, there is no retained match
  to classify as broadening.
- **Inconclusive on incomplete inputs.** If either snapshot has `completeness`
  other than `'complete'`, or if `before.effectiveNamespace` differs from
  `after.effectiveNamespace`, the function returns `status: 'inconclusive'` with
  no findings and a deterministic diagnostic.
- **Bounded offline data.** Inputs are capped at 10,000 services, workloads and
  labels per resource, and 100,000 selector-to-workload comparisons. Evidence is
  capped at `static_tool` (Tier 0).
- **Internal module.** Package exports and live execution are unchanged.
