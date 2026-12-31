# ArchGuard module finding links

`projectArchGuardModuleFindingLinks` in
`packages/evidence/src/archguard-module-finding-links.ts` projects normalized,
module-attributed ArchUnit reports onto ArchGuard findings. Each independently
verified association carries the finding ID, module identity, and exact JUnit
`classname`/`name` pair. Rule names alone never establish module ownership.

The projection delegates module disambiguation and report validation to
`assessArchUnitModuleEvidence`. Every report is checked for the authorized
installation, repository, and head SHA, valid ArchUnit Tier 1 or 2 provenance,
unique artifact ID, and bounded test count before filtering by module. A
failure in one module therefore cannot promote an identically named passing
rule in another. Matching results retain the artifact IDs that supplied the
unambiguous failure. Finding order is preserved, architecture evidence ceilings
are enforced, and existing `test_reproduced` or `runtime_verified` levels are
never lowered.

Missing or duplicate associations do not promote findings. Missing modules
report absence for that finding; incomplete snapshots report unknown and do
not promote. Stale report scopes and repeated artifact IDs fail closed. The
existing unscoped `projectArchGuardCiFindings` contract is unchanged.

This is offline projection only. The caller must independently authorize the
scope, verify module attribution and finding associations, and supply a
complete snapshot. No Java build or customer bytecode is executed or fetched;
CI authentication, upload admission, and live freshness remain outside this
helper and require their respective maintainers and owner decisions.
