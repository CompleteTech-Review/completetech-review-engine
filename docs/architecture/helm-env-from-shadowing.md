# Offline Helm `envFrom` source switch review

`compareHelmEnvFromShadowing` compares two normalized Helm render snapshots for
the same chart. It uses the namespace, workload identity, container, ConfigMap
and Secret inventory, document source coordinates, authority and completeness
conventions from the Helm environment reference checker. A container supplies
its ordered `envFrom` references, each optional prefix, and explicit `env` names.

For each object key, the comparator forms the effective environment name by
adding the `envFrom` prefix. Later `envFrom` entries replace earlier sources
with the same effective name, following Kubernetes ordering. Explicit `env`
names are removed because they override `envFrom`. A finding is emitted only
when both snapshots resolve a name and the winning ConfigMap or Secret identity
changes. Findings carry the effective key and both contributing object names
and source locations; no values are accepted or returned.

Missing optional objects do not affect the comparison. Missing required source
objects produce `source-inventory-incomplete`. A failed or incomplete render,
non-authoritative inventory, or partial external inventory suppresses findings
and returns a distinct diagnostic. Clean results and findings are capped at
`static_tool`. Inputs are bounded to 10,000 objects, workloads, containers,
references and keys.

This is a comparison of supplied normalized inventories. It does not render
charts, establish external inventory completeness, query a cluster, inspect
values, or prove runtime environment contents. Callers must supply both
renderings from equivalent intended inputs and trustworthy source metadata.
