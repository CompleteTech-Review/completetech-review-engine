# Offline Helm lifecycle container port reference checks

`findHelmContainerPortReferenceRegressions` compares caller-normalized workload
documents from a before and after Helm render. It matches API version, kind,
workload name, explicit namespace and container name before comparing lifecycle
actions. An omitted namespace remains distinct from every explicit namespace.

The helper examines only `postStart` and `preStop` `httpGet` and `tcpSocket`
actions. A string port is resolved against the named ports declared by that same
container. A regression is reported when a hook was resolved before and the same
hook position now names a port that the container no longer declares. Each
finding includes workload, namespace when supplied, container, hook, template
path, document index and the unresolved name. Duplicate declarations are
treated as one available name, and input ordering does not affect resolution.

Numeric references are returned in `numericReferences`; actions other than
`httpGet` and `tcpSocket` are returned in `unsupportedActions`. These do not
produce named-port regression findings. If either render is incomplete or
failed, the comparison is `inconclusive` and findings are empty.

Input is bounded to 10,000 templates, documents, containers, ports and lifecycle
actions. Paths and identities are validated and arbitrary fields are not copied
to the result. This is bounded static analysis of normalized data only: it does
not inspect probes, service routing or raw manifests, execute hooks or Helm, or
contact a cluster. Completeness and normalization remain caller claims.
