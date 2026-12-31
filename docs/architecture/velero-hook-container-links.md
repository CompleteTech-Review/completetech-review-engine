# Velero hook container links

`reviewVeleroHookContainerLinks` compares caller-normalized before and after
snapshots of Velero hook declarations and workload container inventories. Each
hook carries an explicit selection of namespace-qualified workload identities,
a phase, a target state, and a source location. Workload inventories list all
container names or explicitly mark the inventory unknown. The checker does not
parse manifests or contact a cluster.

## Comparison behavior

- Hook identity is `(namespace, name, phase)`; workload identity is
  `(namespace, kind, name)`. Duplicate hook or workload identities in a snapshot
  are invalid input. Equal workload names in different namespaces remain distinct.
- A `missing` assessment requires the same hook and selected workload before and
  after, an unchanged named target, complete before and after inventories, and an
  explicit before container inventory containing that name while the after
  inventory does not.
- `workload-removed` means the hook still selects the workload but no after
  workload inventory exists. Unknown selections, unknown target names, unknown
  container inventories, and incomplete inventories are reported as unknown with
  separate reasons.
- Omitted hook targets are reported as `default-omitted`; the checker does not
  resolve Velero's default container. Coordinated target renames do not produce a
  missing-target assessment when the current hook names the new target.
- Assessments include hook phase, workload identity, named target, and hook and
  workload configuration locations when supplied. Command text is not modeled or
  returned. Input sizes are bounded and results are sorted deterministically.

## Evidence and limits

Every report uses `model_inferred` evidence. A missing link describes normalized
configuration only; it does not establish that a hook ran, a backup failed, or
any cluster state. Callers remain responsible for normalization, source
provenance, and inventory completeness. No hook is executed and no cluster is
contacted.
