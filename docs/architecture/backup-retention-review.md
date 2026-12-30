# Backup retention review (RecoveryGuard)

`reviewBackupRetention` compares caller-normalized pgBackRest retention declarations
with independently supplied requirements. The caller must bind the declarations,
inventory completeness, source coordinates, and requirements to the reviewed snapshot.
No configuration parsing, repository access, backup execution, or objective inference
occurs here.

## Comparison contract

- Assessments are scoped by exact `(stanza, repository, kind)` identity. A full
  backup count (`full-count`) can only satisfy a full-count requirement. A time
  declaration (`time`) can only satisfy a time requirement.
- Time quantities use explicit `hour`, `day`, or `week` units and are compared after
  conversion to hours. A full-count quantity has no time unit. No product defaults
  or implicit units are selected.
- An exact or greater declaration is `sufficient`; a valid lower declaration is a
  `shortfall`. Missing declarations, incomplete inventory, malformed quantities,
  uncertain units, and conflicting values remain `unknown`. Multiple identical
  declarations are accepted; differing valid quantities conflict without selecting
  a winner.
- Requirements and declaration scopes produce assessments. A declaration without a
  matching explicit objective is `unknown` with `missing-objective`; the helper never
  invents an objective from declarations. Shortfalls include the source file and line
  coordinates of the declaration. Outputs do not copy configuration values or
  connection details.
- Inputs are bounded to 1,000 requirements and declarations. Identifiers and source
  coordinates are validated; malformed structural input throws the generic
  `invalid normalized input` error. Quantities that are malformed strings are
  represented as unknown assessments. Results and coordinates are sorted
  deterministically, and inputs are not mutated.

Every report and assessment uses `model_inferred`. A declared retention comparison
does not establish that backups ran, can be restored, or meet RPO or RTO objectives.
No backup, restore drill, live system, or connection is accessed.

The helper is standalone under
`packages/evidence/src/backup-retention-review.ts`; it is not wired to a package
export, sandbox, manifest, or UI. Live normalization and authenticated provenance
remain integration work.
