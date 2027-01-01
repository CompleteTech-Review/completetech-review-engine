# Velero restore source fit (RecoveryGuard)

`reviewVeleroRestoreSourceFit` compares caller-normalized backup and restore
observations using the exact cluster, revision, and backup namespace/name identity.
For each explicitly requested restore namespace, it checks the original namespace
against the referenced backup selection before applying the restore's namespace
mapping. Explicit exclusions take precedence. An explicit include that omits the
request is a structural mismatch; a missing, unsupported, incomplete, or
contradictory manifest remains unknown.

Inputs and outputs are bounded. Identifiers and source locations are validated,
arrays must be dense, and results and source references are sorted deterministically.
Conflicting observations for one backup identity do not choose a winner. The helper
does not mutate inputs and is standalone in
`packages/evidence/src/velero-restore-source-fit.ts`; it is not exported or wired to
the normalizer, manifest, or UI.

All results use `model_inferred` evidence. A `fit` result says only that the
normalized backup selection could contain the explicitly requested original
namespace. It does not establish that a restore ran, that data survived, that
recovery succeeded, or that an objective was met. The caller supplies all source
locations; no cluster, backup, or restore is accessed.
