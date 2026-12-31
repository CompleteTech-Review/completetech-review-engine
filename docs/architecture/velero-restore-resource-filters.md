# Velero restore resource filters

`reviewVeleroRestoreResourceFilters` compares two caller-normalized restore
filter definitions against the complete resource-kind inventory supplied for one
backup. Both restore definitions must name that same backup. The report names
newly excluded kinds and includes the previous and current restore coordinates.

## Supported subset

Resource identities use a group and resource pair. The `core` group names
core-group resources. Selectors support `*` and fully qualified
`group/resource` names. A restore selects an inventory kind when its included
set contains that kind or `*`, unless its excluded set contains the kind. A
wildcard include with a specific exclusion is supported. The same fully
qualified kind explicitly present in both lists is inconclusive. An explicit
allowlist therefore excludes inventory kinds omitted from that allowlist when
a previously selected kind is compared with the current restore.
Kinds absent from the supplied backup inventory are ignored.

Unqualified short names and other unknown selector syntax are not expanded or
resolved. They make inventory-kind assessments inconclusive because their
meaning cannot be established offline. A kind present in both the included and
excluded filters is also inconclusive. Duplicate inventory identities, sparse
arrays, malformed records, mismatched backup bindings, and inputs beyond the
bounds throw the fixed `invalid normalized input` error. The helper sorts
identities deterministically and does not mutate inputs.

Inputs are bounded to 1,000 inventory kinds and 1,000 entries per selector
list, with 10,000 selector references total. Identifiers are ASCII strings up
to 128 characters. Results use `model_inferred` evidence. The helper does not
parse manifests, authenticate provenance, access a cluster or backup, interpret
namespace mapping, inspect resource instances, or establish that a restore ran,
succeeded, or recovered data. The caller must supply a complete inventory and
normalized definitions.

The module remains internal to `@ctr/evidence`; shared exports, runtime wiring,
and evidence ceilings are unchanged.
