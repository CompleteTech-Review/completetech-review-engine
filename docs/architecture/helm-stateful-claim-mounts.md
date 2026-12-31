# StatefulSet claim template mount relationships

`inspectHelmStatefulClaimMounts` checks normalized Kubernetes documents from a Helm
render against a projected Helm render inventory. It inspects `apps/v1` StatefulSets
and binds each raw document to the inventory entry with the same template path and
document index. Chart identity and render revision are already bound by the inventory.
The check is internal static evidence: it does not render Helm, contact Kubernetes,
or assert that a claim was provisioned or attached.

For each StatefulSet, a `volumeMounts[].name` or `volumeDevices[].name` in an ordinary
or init container consumes the claim template with that name in the same pod template.
Consumers in another StatefulSet, namespace, or rendered document do not count. A
consumer with no same-named claim template is reported as `missing-claim-template`.
A unique claim template with no consumer is reported as `unused-claim-template` only
when both ordinary and init container mount/device inventories and the explicit volume
inventory are present and well formed.

Duplicate claim template names are reported as `ambiguous-claim-template`. A claim
template whose name also appears in `spec.template.spec.volumes` is surfaced as a
`claim-name-collides-with-volume` diagnostic and is excluded from missing or unused
conclusions because the pod reference is not uniquely attributable to the claim.
Malformed or absent pod inventory also suppresses definite relationship findings for
that StatefulSet. Incomplete and failed render inventories produce only a render
diagnostic. A raw document that does not match the inventory identity at its path and
document index produces an `inventory-document-mismatch` diagnostic and is not checked.

The input is expected to contain caller-decoded Kubernetes documents that correspond
to the projected inventory's path and document index. The check follows only the
StatefulSet pod template's `containers`, `initContainers`, `volumes`, and
`volumeClaimTemplates`. It does not infer references from subPath expressions, external
controllers, or runtime behavior. An empty but explicitly present `containers` array
counts as known; absent `initContainers` and optional mount/device arrays count as
empty. Unsupported workload kinds and ephemeral containers are outside this check.
