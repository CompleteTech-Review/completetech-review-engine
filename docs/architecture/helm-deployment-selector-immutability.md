# Helm Deployment selector immutability

`compareHelmDeploymentSelectorImmutability` compares caller-decoded selector
observations against two `helm-render-inventory` projections. It pairs retained
`apps/v1` Deployments by rendered namespace and resource name, then reports a
changed immutable selector with the source template path and document index from
both renders. The selector finding is independent of the existing workload
selector-to-template-label review: coordinated edits to both fields still change
the Deployment selector.

The input contract is a complete projected render on each side, the same chart
and render context, and one observation for each Deployment being compared.
`matchLabels` is compared independent of map order. Supported `matchExpressions`
operators are `In`, `NotIn`, `Exists`, and `DoesNotExist`; expression order and
the order of values are ignored, while operators remain significant. Invalid
normalized observations and duplicate rendered Deployment identities are
rejected. Deployments absent from either render, moved to another namespace, or
replaced with another resource kind are not treated as retained pairs.

This is a static comparison of locally rendered, caller-decoded data. Its
evidence ceiling is `static_tool`: it does not submit a manifest to Kubernetes,
and does not establish whether a cluster accepted or applied an update. A
changed selector is a static update risk because Kubernetes treats a Deployment
selector as immutable; an attempted update may be rejected and needs review
against the target cluster and rollout plan.
