# SupplyShield configuration source selection

`runSupplyPackReportsWithConfigSource` is an offline adapter around the existing
OSV-Scanner and Trivy filesystem report runner. For every requested tool it
calls `selectToolConfigSource` with trusted base and head repository IDs and
that tool's repository and platform references. A fork selects only the
platform reference; a same-repository snapshot can select the trusted
repository reference. The executor receives both the opaque reference and its
source namespace, and each local outcome carries the same attribution.

The adapter resolves the full selection before invoking either executor or
ingestion. Missing platform configuration on a fork and unknown repository
identity return an unavailable result without side effects. Equal reference
strings remain distinct because resolution is explicitly namespaced. The
existing validated pack version checks and evidence artifact bindings continue
through the underlying runner.

Offline tests use synthetic reports and ports. They cover fork/platform
selection, reference collisions, same-repository selection, missing platform
configuration, unknown identity, pinned versions and artifact bindings. They
do not authenticate repository metadata, fetch configs, run scanners, prove
sandbox isolation, verify proxy policy, or persist source attribution in an
evidence schema. Live orchestration and those platform guarantees remain open.
