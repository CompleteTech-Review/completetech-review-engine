# Offline Helm role binding links

`reviewHelmRoleBindingLinks` checks caller-normalized `roleRef` metadata against
the resources in one `projectHelmRenderInventory` result. Every reference names
the template path and document index of its rendered RoleBinding or
ClusterRoleBinding. The binding kind and namespace come from that exact render
document; the optional supplied namespace, when present, must agree. Diagnostics
retain chart name and version, binding identity, source path and document index.

The normalized reference contains `apiGroup`, `kind` and `name`. Only
`rbac.authorization.k8s.io` Role and ClusterRole targets are supported. A
RoleBinding resolves a Role in its rendered namespace, or in the caller's
effective namespace when the manifest omits one. It resolves a ClusterRole
cluster wide. Rendered targets in any version of the RBAC API group are counted;
a ClusterRole manifest's namespace does not affect its identity. References must
identify v1 binding documents. A ClusterRoleBinding resolves ClusterRoles
cluster wide. A Role reference on a ClusterRoleBinding is reported as unresolved
scope because a
namespaced Role cannot be bound from a cluster scoped binding. Other API groups
and target kinds are invalid target kinds.

An optional external target inventory accepts normalized Role and ClusterRole
identities. The caller separately declares whether that inventory is complete.
An exact target in the rendered inventory is `rendered`; otherwise an exact
external identity is `external`. A target is `absent` only when the render is
complete and the caller declares the external inventory complete. Incomplete or
failed renders, and incomplete external inventories without a matching target,
produce `unresolved` rather than an absence claim.

Inputs are limited to 10,000 resources, bindings and external targets. Names and
API group identifiers use the package's normalized identifier format. Duplicate
rendered resource identities, source references and external target identities
are rejected. Results carry only `static_tool` evidence. This helper does not
extract roleRefs from YAML, parse manifests, verify render execution or external
inventory completeness, check subjects or permissions, or query a live cluster;
callers own normalization and those execution claims.
