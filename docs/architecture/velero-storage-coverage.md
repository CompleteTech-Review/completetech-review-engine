# Velero storage location coverage

`reviewVeleroStorageCoverage` compares caller-normalized schedules with a
caller-supplied backup storage location inventory. Schedule identity and location
matching use namespace and name, so equal names in different namespaces remain
separate. Every schedule and the inventory must match the caller's revision before
the check reports coverage.

An explicit storage location reference is `observed` when it appears in the same
namespace in the supplied inventory. A missing explicit reference is `missing` only
when that revision's inventory is complete; otherwise its status is `unknown`.
Schedules without an explicit reference are `unresolved` unless a complete inventory
contains exactly one location in that namespace marked as the default, with no
unknown default status. Paused status is retained on every assessment and does not
change whether the reference exists.

Inputs are bounded to 1,000 schedules and 1,000 locations. Output contains only
validated namespace and name identifiers, fixed status and reason codes, and
`model_inferred` evidence. It does not read credentials or establish backup success,
object availability, or recoverability. No restore drill or backup execution is run
or implied. The caller remains responsible for authenticating and binding normalized
observations to the stated revision.
