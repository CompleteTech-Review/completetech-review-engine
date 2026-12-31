# Offline Helm image pull Secret links

`checkHelmPullSecretLinks` scans caller-decoded Helm documents for pod template
`spec.imagePullSecrets` entries and compares their namespaced identities with an
independently supplied Secret inventory. It supports Pods, Deployments,
ReplicaSets, DaemonSets, StatefulSets, Jobs, and CronJobs. Every finding carries
chart identity, render revision, workload identity, template path, document
index, target identity, and `static_tool` evidence.

The inventory contains namespace status metadata (`authoritative`, `external`,
or `uncertain`) and Secret `(namespace, name)` identities only. A name absent
from an authoritative namespace is a confirmed `missing-secret` finding. An
absent name in an external namespace is an external reference; an absent name
in an uncertain or unlisted namespace, or a reference without workload
namespace metadata, is uncertain. A Secret identity present in the inventory
resolves the reference. ConfigMaps and other resource kinds do not resolve
image pull Secret references.

Failed or incomplete renders produce no reference conclusions. Inputs are
bounded to 10,000 templates, documents, references, inventory namespaces and
Secret identities, and output is capped at 10,000 references. Duplicate
namespace and Secret identities are rejected. Results sort by source and
workload/target identity, so input ordering does not affect findings.

The module accepts decoded documents and identity metadata only. It does not
invoke Helm, access a cluster, inspect Secret contents, validate registry
credentials, or attempt image pulls. `static_tool` is the evidence ceiling and
does not prove that the supplied inventory is complete or independently
authenticated. Malformed pod reference lists are diagnosed without treating
them as absent. Focused verification command:
`pnpm --filter @ctr/evidence exec vitest run test/helm-pull-secret-links.test.ts`.
