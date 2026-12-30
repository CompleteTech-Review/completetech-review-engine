# Offline Helm pod priority class reference review

`reviewHelmPodPriorityLinks` checks explicit `priorityClassName` values extracted
from normalized rendered workload pod templates. Each reference is bound to the
projected inventory using the same template path and document index as the
ServiceAccount link checker. Deployment, StatefulSet, DaemonSet, ReplicaSet and
CronJob documents are eligible. An omitted priority class is the Kubernetes
default and produces no diagnostic.

PriorityClasses are cluster scoped, so a match uses the exact class name across
all workload namespaces. Only `scheduling.k8s.io/v1` `PriorityClass` resources
without a namespace count as rendered definitions. Callers can supply an
independent external class inventory for classes that are not rendered by the
chart, including built-in classes such as `system-node-critical`. A supplied
external identity is reported as external even when that inventory is partial.
Absence is reported only when both the Helm render and the external class
inventory are explicitly complete. Failed or incomplete renders, and incomplete
or omitted external inventory, leave unmatched references unresolved.

Duplicate resource identities, duplicate cluster scoped class definitions,
duplicate external identities, duplicate workload source entries, and references
to missing or non-workload documents are rejected. Diagnostics are sorted by
template path and document index and include chart, workload, class, source and
`static_tool` evidence level.

Inputs and result counts are bounded to 10,000 normalized resources, workload
references and external classes; names are limited to 256 characters. This
package-local helper consumes caller-normalized facts only. It does not run
Helm, inspect raw templates, query Kubernetes, determine whether a class is a
built-in, or infer scheduling outcomes. Render completeness, workload extraction,
external inventory scope and completeness remain claims of the caller, and
static evidence cannot prove cluster availability or pod scheduling behavior.
