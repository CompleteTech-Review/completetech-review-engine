/** Offline comparison of normalized dbt snapshot metadata names and consumer references. */
export const DBT_SNAPSHOT_COLUMN_RENAMES_VERSION = '1.0.0';

const ITEM_LIMIT = 5000;
const MAPPING_LIMIT = 32;
const COLUMN_LIMIT = 5000;
const REFERENCE_LIMIT = 5000;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_$-]{0,127}$/;

export interface DbtSnapshotMetadataMapping {
  readonly role: string;
  readonly name: string;
}
export interface DbtSnapshotColumnInventory {
  readonly unique_id: string;
  readonly mappingComplete: boolean;
  readonly outputComplete: boolean;
  readonly mappings: readonly DbtSnapshotMetadataMapping[];
  readonly columns: readonly string[];
}
export interface DbtSnapshotConsumerReference {
  readonly role: string;
  readonly column: string;
}
export interface DbtSnapshotConsumer {
  readonly snapshot_id: string;
  readonly unique_id: string;
  readonly referenceComplete: boolean;
  readonly references: readonly DbtSnapshotConsumerReference[];
}
export interface DbtSnapshotColumnRenamesInput {
  readonly before: readonly DbtSnapshotColumnInventory[];
  readonly after: readonly DbtSnapshotColumnInventory[];
  readonly beforeConsumers: readonly DbtSnapshotConsumer[];
  readonly afterConsumers: readonly DbtSnapshotConsumer[];
}
export type DbtSnapshotColumnRenameReason = 'column-removed' | 'name-reused-for-different-role';
export interface DbtSnapshotColumnRenameFinding {
  readonly snapshotId: string;
  readonly consumerId: string;
  readonly role: string;
  readonly priorName: string;
  readonly resolvedName: string;
  readonly reason: DbtSnapshotColumnRenameReason;
  readonly evidenceLevel: 'model_inferred';
}
export type DbtSnapshotColumnRenameDiagnostic =
  | {
      readonly code: 'incomplete-metadata-mapping';
      readonly snapshotId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'incomplete-output-inventory';
      readonly snapshotId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unresolved-consumer-references';
      readonly snapshotId: string;
      readonly consumerId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'duplicate-metadata-role';
      readonly snapshotId: string;
      readonly role: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'duplicate-metadata-name';
      readonly snapshotId: string;
      readonly name: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'duplicate-consumer';
      readonly snapshotId: string;
      readonly consumerId: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unresolved-metadata-role';
      readonly snapshotId: string;
      readonly consumerId: string;
      readonly role: string;
      readonly evidenceLevel: 'model_inferred';
    };
export interface DbtSnapshotColumnRenamesReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_COLUMN_RENAMES_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSnapshotColumnRenameFinding[];
  readonly diagnostics: readonly DbtSnapshotColumnRenameDiagnostic[];
}

const invalid = (): never => {
  throw new Error('invalid normalized dbt snapshot column rename input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
};
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  ID_PATTERN.test(value) &&
  value.split('/').every((part) => part && part !== '.' && part !== '..');
const validName = (value: unknown): value is string =>
  typeof value === 'string' && NAME_PATTERN.test(value);

/** Compares caller-normalized, version-bound snapshot metadata and explicit consumer references. */
export function reviewDbtSnapshotColumnRenames(
  input: DbtSnapshotColumnRenamesInput,
): DbtSnapshotColumnRenamesReport {
  if (
    !record(input) ||
    !dense(input.before) ||
    !dense(input.after) ||
    !dense(input.beforeConsumers) ||
    !dense(input.afterConsumers) ||
    input.before.length > ITEM_LIMIT ||
    input.after.length > ITEM_LIMIT ||
    input.beforeConsumers.length > ITEM_LIMIT ||
    input.afterConsumers.length > ITEM_LIMIT
  )
    invalid();

  const diagnostics: DbtSnapshotColumnRenameDiagnostic[] = [];
  const normalizeSnapshots = (rows: readonly DbtSnapshotColumnInventory[]) => {
    const result = new Map<string, DbtSnapshotColumnInventory>();
    for (const row of rows) {
      if (
        !record(row) ||
        !validId(row.unique_id) ||
        typeof row.mappingComplete !== 'boolean' ||
        typeof row.outputComplete !== 'boolean' ||
        !dense(row.mappings) ||
        row.mappings.length > MAPPING_LIMIT ||
        !dense(row.columns) ||
        row.columns.length > COLUMN_LIMIT ||
        result.has(row.unique_id)
      )
        invalid();
      const roles = new Set<string>();
      const names = new Set<string>();
      for (const mapping of row.mappings) {
        if (!record(mapping) || !validName(mapping.role) || !validName(mapping.name)) invalid();
        if (roles.has(mapping.role))
          diagnostics.push({
            code: 'duplicate-metadata-role',
            snapshotId: row.unique_id,
            role: mapping.role,
            evidenceLevel: 'model_inferred',
          });
        if (names.has(mapping.name))
          diagnostics.push({
            code: 'duplicate-metadata-name',
            snapshotId: row.unique_id,
            name: mapping.name,
            evidenceLevel: 'model_inferred',
          });
        roles.add(mapping.role);
        names.add(mapping.name);
      }
      const columns = new Set<string>();
      for (const column of row.columns) {
        if (!validName(column) || columns.has(column)) invalid();
        columns.add(column);
      }
      result.set(row.unique_id, { ...row, mappings: [...row.mappings], columns: [...row.columns] });
    }
    return result;
  };
  const before = normalizeSnapshots(input.before);
  const after = normalizeSnapshots(input.after);
  const ambiguousConsumerKeys = new Set<string>();
  const normalizeConsumers = (rows: readonly DbtSnapshotConsumer[]) => {
    const result = new Map<string, DbtSnapshotConsumer>();
    for (const row of rows) {
      if (
        !record(row) ||
        !validId(row.snapshot_id) ||
        !validId(row.unique_id) ||
        typeof row.referenceComplete !== 'boolean' ||
        !dense(row.references) ||
        row.references.length > REFERENCE_LIMIT
      )
        invalid();
      const key = `${row.snapshot_id}\0${row.unique_id}`;
      if (result.has(key)) {
        ambiguousConsumerKeys.add(key);
        diagnostics.push({
          code: 'duplicate-consumer',
          snapshotId: row.snapshot_id,
          consumerId: row.unique_id,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const references: DbtSnapshotConsumerReference[] = [];
      const seen = new Set<string>();
      for (const reference of row.references) {
        if (!record(reference) || !validName(reference.role) || !validName(reference.column))
          invalid();
        const refKey = `${reference.role}\0${reference.column}`;
        if (seen.has(refKey)) invalid();
        seen.add(refKey);
        references.push({ role: reference.role, column: reference.column });
      }
      result.set(key, { ...row, references });
    }
    return result;
  };
  const oldConsumers = normalizeConsumers(input.beforeConsumers);
  const newConsumers = normalizeConsumers(input.afterConsumers);
  const findingKeys = new Set<string>();
  const findings: DbtSnapshotColumnRenameFinding[] = [];
  const diagnosticKeys = new Set<string>();
  const addDiagnostic = (diagnostic: DbtSnapshotColumnRenameDiagnostic) => {
    const key = JSON.stringify(diagnostic);
    if (!diagnosticKeys.has(key)) {
      diagnostics.push(diagnostic);
      diagnosticKeys.add(key);
    }
  };

  for (const [snapshotId, next] of [...after].sort(([a], [b]) => compareText(a, b))) {
    const prior = before.get(snapshotId);
    if (!prior) continue;
    if (!prior.mappingComplete || !next.mappingComplete) {
      addDiagnostic({
        code: 'incomplete-metadata-mapping',
        snapshotId,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!prior.outputComplete || !next.outputComplete) {
      addDiagnostic({
        code: 'incomplete-output-inventory',
        snapshotId,
        evidenceLevel: 'model_inferred',
      });
      for (const current of newConsumers.values()) {
        const old = oldConsumers.get(`${current.snapshot_id}\0${current.unique_id}`);
        if (
          current.snapshot_id === snapshotId &&
          old &&
          (!old.referenceComplete || !current.referenceComplete)
        )
          addDiagnostic({
            code: 'unresolved-consumer-references',
            snapshotId,
            consumerId: current.unique_id,
            evidenceLevel: 'model_inferred',
          });
      }
      continue;
    }
    if (
      diagnostics.some(
        (item) =>
          'snapshotId' in item &&
          item.snapshotId === snapshotId &&
          (item.code === 'duplicate-metadata-role' || item.code === 'duplicate-metadata-name'),
      )
    )
      continue;
    const priorRoles = new Map(prior.mappings.map(({ role, name }) => [role, name]));
    const nextRoles = new Map(next.mappings.map(({ role, name }) => [role, name]));
    for (const [key, current] of [...newConsumers].sort(([a], [b]) => compareText(a, b))) {
      if (current.snapshot_id !== snapshotId) continue;
      const old = oldConsumers.get(key);
      if (!old) continue;
      if (ambiguousConsumerKeys.has(key)) continue;
      if (!old.referenceComplete || !current.referenceComplete) {
        addDiagnostic({
          code: 'unresolved-consumer-references',
          snapshotId,
          consumerId: current.unique_id,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      let unresolved = false;
      for (const reference of current.references) {
        const oldName = priorRoles.get(reference.role);
        const newName = nextRoles.get(reference.role);
        if (oldName === undefined || newName === undefined) {
          addDiagnostic({
            code: 'unresolved-metadata-role',
            snapshotId,
            consumerId: current.unique_id,
            role: reference.role,
            evidenceLevel: 'model_inferred',
          });
          unresolved = true;
          break;
        }
        if (reference.column !== oldName || oldName === newName) continue;
        const reusedByOtherRole = next.mappings.some(
          (mapping) => mapping.role !== reference.role && mapping.name === oldName,
        );
        if (next.columns.includes(oldName) && !reusedByOtherRole) continue;
        const reason: DbtSnapshotColumnRenameReason = reusedByOtherRole
          ? 'name-reused-for-different-role'
          : 'column-removed';
        const finding: DbtSnapshotColumnRenameFinding = {
          snapshotId,
          consumerId: current.unique_id,
          role: reference.role,
          priorName: oldName,
          resolvedName: newName,
          reason,
          evidenceLevel: 'model_inferred',
        };
        const findingKey = JSON.stringify(finding);
        if (!findingKeys.has(findingKey)) {
          findings.push(finding);
          findingKeys.add(findingKey);
        }
      }
      if (unresolved)
        findings.splice(
          0,
          findings.length,
          ...findings.filter(
            (finding) =>
              !(finding.snapshotId === snapshotId && finding.consumerId === current.unique_id),
          ),
        );
    }
  }
  findings.sort(
    (a, b) =>
      compareText(a.snapshotId, b.snapshotId) ||
      compareText(a.consumerId, b.consumerId) ||
      compareText(a.role, b.role),
  );
  diagnostics.sort(
    (a, b) =>
      compareText(a.snapshotId, b.snapshotId) ||
      compareText(a.code, b.code) ||
      ('consumerId' in a ? compareText(a.consumerId, 'consumerId' in b ? b.consumerId : '') : 0),
  );
  return {
    validatorVersion: DBT_SNAPSHOT_COLUMN_RENAMES_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
