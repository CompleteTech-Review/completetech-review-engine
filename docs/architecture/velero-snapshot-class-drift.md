# Velero snapshot class drift (RecoveryGuard)

`reviewVeleroSnapshotClassDrift` compares caller-normalized explicit CSI snapshot
class selections for matching Velero backup scopes across two revisions. A scope is
matched by cluster, namespace, and schedule name; selected volumes are then matched
by their caller-supplied volume identity.

## Comparison contract

- Only a volume explicitly selecting a class in both matching schedules is compared.
  Newly selected volumes and volumes no longer explicitly selected are outside the
  comparison. Provider defaults and inferred class choices are not used.
- Each revision supplies cluster-scoped class inventories with explicit CSI driver
  identities. The prior selection must resolve to exactly one class in a complete
  baseline inventory before drift can be reported.
- If the current explicit class is absent from a complete inventory, the result is
  `absent`. If it resolves uniquely to a different driver, the result is
  `driver-changed`. A duplicate current class name is `unknown` with
  `ambiguous-class`; incomplete inventories and schedule source evidence also remain
  `unknown` rather than being treated as confirmed absence.
- A class may be renamed without drift when the selection is updated and the new
  class resolves to the same driver. Equal class names in separate clusters are
  evaluated against their own inventories.
- Inputs are caller-normalized and bounded to 1,000 schedules and inventories per
  revision, 1,000 classes per cluster inventory and selections per schedule, and
  10,000 total class and selection references per revision. Malformed or duplicate
  schedule identities, duplicate volume selections, and oversized input fail with a
  generic error. Results are deterministic and inputs are not mutated.

Reports carry `model_inferred` evidence. They review configuration declarations only;
they do not establish snapshot creation, backup success, data integrity, restore
success, or recovery readiness. No cluster, CSI driver, or storage credential is
accessed. Inventory completeness, source evidence, driver identities, and revision
binding remain caller responsibilities.
