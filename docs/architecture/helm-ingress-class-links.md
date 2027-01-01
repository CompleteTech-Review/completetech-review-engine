# Offline Helm IngressClass link observations

`inspectHelmIngressClassLinks` checks normalized `networking.k8s.io/v1` Ingress
objects against normalized cluster-scoped `networking.k8s.io/v1` IngressClass
declarations from a rendered inventory. It reads only `spec.ingressClassName`;
controller-specific annotations and default-class behavior do not affect results.

Each Ingress produces one observation with its template path and document
position. A single matching class is `resolved`, repeated declarations with the
same name are `duplicate-class`, and an omitted explicit selection is
`missing-explicit-selection`. If a selected class is absent, the result is
`missing-class` only when the caller sets `completeClassInventory` to `true`;
otherwise it is `unknown-external-dependency`. Class inventory scope is asserted
independently from rendered Ingress objects because charts can depend on
pre-existing cluster objects. Ingresses in different namespaces can refer to
the same cluster-scoped class. Observations are sorted by template path and
document index and carry the `static_tool` evidence level.

Inputs are already normalized. The caller is responsible for YAML decoding,
render attribution, and asserting whether its inventory covers all relevant
IngressClass declarations. This helper does not run Helm, contact a cluster,
interpret controller annotations, select a default class, validate the full
Kubernetes schema, or establish runtime behavior. A missing class is a
render-inventory observation, not proof that deployment will fail.
