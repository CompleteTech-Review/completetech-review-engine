# Velero restore claim coherence

`reviewVeleroRestoreClaimCoherence` checks whether caller-normalized selected
volumes that map to one target persistent volume claim cite a consistent captured
snapshot identity. Each resolved observation supplies the selected workload and
volume, the explicitly mapped target namespace and claim name, and the captured
snapshot namespace and name. Target claim identity is the exact namespace and
claim-name pair, so similarly named claims in different namespaces remain
separate and explicit remapping determines which observations share a group.

## Contract

- A target claim with more than one distinct captured snapshot identity is a
  `conflict`; its sorted references identify the affected workload and volume.
- A single snapshot identity with no missing captured identity is `consistent`.
  A missing volume-data identity makes the group `unknown`; it is not treated as
  a conflict. When known identities already conflict, the group remains a
  `conflict` and also reports `hasUnknownCapturedIdentity`.
- Selected volumes without a resolved target claim go in `unresolved` and are
  not assigned to an invented claim group.
- Repeated equivalent observations are collapsed. A single selected workload
  volume mapped to different target claims or captured identities is rejected as
  ambiguous. Namespaces are part of both workload and target claim identity.
- Each input collection is limited to 1,000 items and total supplied references
  to 10,000. Identities and source locations are validated, and groups,
  snapshots, and references are sorted deterministically.

## Evidence and limits

All output uses `model_inferred` evidence. The helper evaluates only caller
supplied normalized mappings and snapshot identities. It performs no cluster
reads, backup operations, restore, or runtime checks, and makes no claim that
data was lost or that a restore will behave a particular way.

## Integration status

The helper is internal and standalone in
`packages/evidence/src/velero-restore-claim-coherence.ts`. It is not wired to
package exports, a Velero normalizer, a RecoveryGuard manifest, or UI. Supplying
authenticated mappings and captured identities remains integration work.
