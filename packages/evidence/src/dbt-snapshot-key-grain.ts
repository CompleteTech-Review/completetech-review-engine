/** Offline comparison of explicit dbt snapshot identities and trusted source candidate keys. */
export const DBT_SNAPSHOT_KEY_GRAIN_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const COLUMN_LIMIT = 256;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const COLUMN_PATTERN = /^[A-Za-z_][A-Za-z0-9_$]{0,127}$/;

export interface DbtSnapshotKeyGrainSide {
  /** Caller supplied candidate keys for the source at this revision. */
  readonly candidateKeys: readonly (readonly string[])[];
  /** Explicit source-column to retained-snapshot-column mappings. */
  readonly mappings: readonly { readonly sourceColumn: string; readonly snapshotColumn: string }[];
  /** False means the candidate-key inventory may be incomplete. */
  readonly evidenceComplete: boolean;
}

export interface DbtSnapshotKeyGrainSnapshot {
  readonly unique_id: string;
  /** Retained snapshot identity columns; expected to be unchanged across the comparison. */
  readonly snapshotIdentity: readonly string[];
  readonly before: DbtSnapshotKeyGrainSide;
  readonly after: DbtSnapshotKeyGrainSide;
}

export interface DbtSnapshotKeyGrainInput {
  readonly snapshots: readonly DbtSnapshotKeyGrainSnapshot[];
}

export interface DbtSnapshotKeyGrainFinding {
  readonly unique_id: string;
  readonly code: 'source-grain-no-longer-covered';
  readonly previouslyCoveredKeys: readonly (readonly string[])[];
  readonly currentCoveredKeys: readonly (readonly string[])[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotKeyGrainDiagnostic {
  readonly unique_id: string;
  readonly code: 'missing-grain-evidence' | 'incomplete-grain-evidence';
  readonly side?: 'before' | 'after';
  readonly evidenceLevel: 'model_inferred';
}

const invalid = (): never => {
  throw new Error('invalid normalized dbt snapshot key grain input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const dense = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!(index in value)) return false;
  return true;
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validId = (value: unknown): value is string =>
  typeof value === 'string' &&
  ID_PATTERN.test(value) &&
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const validColumn = (value: unknown): value is string =>
  typeof value === 'string' && COLUMN_PATTERN.test(value);

function normalizeSide(value: unknown): {
  readonly candidateKeys: readonly (readonly string[])[];
  readonly mappings: ReadonlyMap<string, string>;
  readonly evidenceComplete: boolean;
} {
  if (!record(value)) invalid();
  const input = value as Record<string, unknown>;
  const keyValues = input['candidateKeys'];
  const mappingValues = input['mappings'];
  const evidenceComplete = input['evidenceComplete'];
  if (!dense(keyValues) || !dense(mappingValues) || typeof evidenceComplete !== 'boolean')
    invalid();
  const keys = keyValues as readonly unknown[];
  const mappingRecords = mappingValues as readonly unknown[];
  const complete = evidenceComplete as boolean;
  if (keys.length > ITEM_LIMIT || mappingRecords.length > ITEM_LIMIT) invalid();
  const candidateKeys: string[][] = [];
  const keySignatures = new Set<string>();
  for (const key of keys) {
    if (!dense(key) || key.length === 0 || key.length > COLUMN_LIMIT) invalid();
    const keyColumns = key as readonly unknown[];
    const columns: string[] = [];
    for (const column of keyColumns) {
      if (!validColumn(column)) invalid();
      columns.push(column as string);
    }
    if (new Set(columns).size !== columns.length) invalid();
    const signature = JSON.stringify([...columns].sort(compareText));
    if (keySignatures.has(signature)) invalid();
    keySignatures.add(signature);
    candidateKeys.push(columns);
  }
  const mappings = new Map<string, string>();
  const targets = new Set<string>();
  for (const mapping of mappingRecords) {
    if (!record(mapping)) invalid();
    const item = mapping as Record<string, unknown>;
    if (!validColumn(item['sourceColumn']) || !validColumn(item['snapshotColumn'])) invalid();
    const sourceColumn = item['sourceColumn'] as string;
    const snapshotColumn = item['snapshotColumn'] as string;
    if (mappings.has(sourceColumn) || targets.has(snapshotColumn)) invalid();
    mappings.set(sourceColumn, snapshotColumn);
    targets.add(snapshotColumn);
  }
  return { candidateKeys, mappings, evidenceComplete: complete };
}

/** Reports only complete-evidence transitions from at least one covered key to none. */
export function compareDbtSnapshotKeyGrain(input: DbtSnapshotKeyGrainInput): {
  readonly validatorVersion: typeof DBT_SNAPSHOT_KEY_GRAIN_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSnapshotKeyGrainFinding[];
  readonly diagnostics: readonly DbtSnapshotKeyGrainDiagnostic[];
} {
  if (!record(input) || !dense(input.snapshots) || input.snapshots.length > ITEM_LIMIT) invalid();
  const snapshots = new Map<string, DbtSnapshotKeyGrainSnapshot>();
  for (const snapshot of input.snapshots) {
    if (!record(snapshot) || !validId(snapshot.unique_id) || snapshots.has(snapshot.unique_id))
      invalid();
    if (
      !dense(snapshot.snapshotIdentity) ||
      snapshot.snapshotIdentity.length === 0 ||
      snapshot.snapshotIdentity.length > COLUMN_LIMIT
    )
      invalid();
    const identity = snapshot.snapshotIdentity.map((column) => {
      if (!validColumn(column)) invalid();
      return column;
    });
    if (new Set(identity).size !== identity.length) invalid();
    snapshots.set(snapshot.unique_id, {
      unique_id: snapshot.unique_id,
      snapshotIdentity: identity,
      before: snapshot.before,
      after: snapshot.after,
    });
  }

  const findings: DbtSnapshotKeyGrainFinding[] = [];
  const diagnostics: DbtSnapshotKeyGrainDiagnostic[] = [];
  const covered = (side: ReturnType<typeof normalizeSide>, identity: ReadonlySet<string>) =>
    side.candidateKeys.filter((key) =>
      key.every((column) => {
        const mapped = side.mappings.get(column);
        return mapped !== undefined && identity.has(mapped);
      }),
    );

  for (const snapshot of [...snapshots.values()].sort((a, b) =>
    compareText(a.unique_id, b.unique_id),
  )) {
    const identity = new Set(snapshot.snapshotIdentity);
    const before = normalizeSide(snapshot.before);
    const after = normalizeSide(snapshot.after);
    if (!before.evidenceComplete || before.candidateKeys.length === 0) {
      diagnostics.push({
        unique_id: snapshot.unique_id,
        code:
          before.candidateKeys.length === 0
            ? 'missing-grain-evidence'
            : 'incomplete-grain-evidence',
        side: 'before',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!after.evidenceComplete || after.candidateKeys.length === 0) {
      diagnostics.push({
        unique_id: snapshot.unique_id,
        code:
          after.candidateKeys.length === 0 ? 'missing-grain-evidence' : 'incomplete-grain-evidence',
        side: 'after',
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    const previouslyCoveredKeys = covered(before, identity)
      .map((key) => [...key].sort(compareText))
      .sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
    const currentCoveredKeys = covered(after, identity)
      .map((key) => [...key].sort(compareText))
      .sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
    if (previouslyCoveredKeys.length > 0 && currentCoveredKeys.length === 0) {
      findings.push({
        unique_id: snapshot.unique_id,
        code: 'source-grain-no-longer-covered',
        previouslyCoveredKeys,
        currentCoveredKeys,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: DBT_SNAPSHOT_KEY_GRAIN_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
