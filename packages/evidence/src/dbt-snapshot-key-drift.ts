/** Offline comparison of resolved unique_key declarations for retained dbt snapshots. */
export const DBT_SNAPSHOT_KEY_DRIFT_VERSION = '1.0.0';

const SNAPSHOT_LIMIT = 1000;
const KEY_PARTS_LIMIT = 32;
const RAW_VALUE_LIMIT = 512;
const ID_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./-]{0,511}$/;
const FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const SIMPLE_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const STRATEGY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface DbtSnapshotKeySource {
  readonly file: string;
  readonly line: number;
}

export type DbtSnapshotKeyValue =
  | { readonly kind: 'identifier'; readonly value: string }
  | { readonly kind: 'list'; readonly values: readonly string[] }
  | { readonly kind: 'sql-expression'; readonly raw: string }
  | { readonly kind: 'unresolved-macro'; readonly raw: string }
  | { readonly kind: 'missing' };

export interface DbtSnapshotKeyEntry {
  readonly unique_id: string;
  readonly name: string;
  readonly package_name: string;
  readonly strategy?: string | null;
  readonly unique_key: DbtSnapshotKeyValue;
  readonly source: DbtSnapshotKeySource;
}

export interface DbtSnapshotKeyInventory {
  /** False means absence cannot establish removal and comparisons are withheld. */
  readonly complete: boolean;
  readonly snapshots: readonly DbtSnapshotKeyEntry[];
}

export interface DbtSnapshotKeyDriftInput {
  readonly before: DbtSnapshotKeyInventory;
  readonly after: DbtSnapshotKeyInventory;
}

export type DbtSnapshotKeyDriftStatus =
  'unchanged' | 'reordered' | 'components-changed' | 'unknown-configuration';

export interface DbtSnapshotKeyDriftObservation {
  readonly unique_id: string;
  readonly name: string;
  readonly package_name: string;
  readonly status: DbtSnapshotKeyDriftStatus;
  readonly beforeKey: readonly string[] | null;
  readonly afterKey: readonly string[] | null;
  readonly addedComponents: readonly string[];
  readonly removedComponents: readonly string[];
  readonly reordered: boolean;
  readonly beforeStrategy: string | null;
  readonly afterStrategy: string | null;
  readonly beforeSource: DbtSnapshotKeySource;
  readonly afterSource: DbtSnapshotKeySource;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotInventoryChange {
  readonly unique_id: string;
  readonly name: string;
  readonly package_name: string;
  readonly source: DbtSnapshotKeySource;
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotKeyDriftDiagnostic {
  readonly code: 'incomplete-inventory';
  readonly side: 'before' | 'after';
}

export interface DbtSnapshotKeyDriftReport {
  readonly validatorVersion: typeof DBT_SNAPSHOT_KEY_DRIFT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly observations: readonly DbtSnapshotKeyDriftObservation[];
  readonly removed: readonly DbtSnapshotInventoryChange[];
  readonly added: readonly DbtSnapshotInventoryChange[];
  readonly diagnostics: readonly DbtSnapshotKeyDriftDiagnostic[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}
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
  !value.split('/').some((part) => !part || part === '.' || part === '..');
const validSource = (value: unknown): value is DbtSnapshotKeySource =>
  record(value) &&
  typeof value.file === 'string' &&
  FILE_PATTERN.test(value.file) &&
  Number.isSafeInteger(value.line) &&
  (value.line as number) >= 1;
const validRaw = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= RAW_VALUE_LIMIT;

interface NormalizedEntry {
  readonly unique_id: string;
  readonly name: string;
  readonly package_name: string;
  readonly strategy: string | null;
  readonly key: readonly string[] | null;
  readonly source: DbtSnapshotKeySource;
}

const normalizeKey = (value: unknown): readonly string[] | null => {
  if (!record(value) || typeof value.kind !== 'string') fail();
  if (value.kind === 'identifier') {
    if (typeof value.value !== 'string' || !SIMPLE_IDENTIFIER_PATTERN.test(value.value)) fail();
    return [value.value];
  }
  if (value.kind === 'list') {
    if (!dense(value.values) || value.values.length < 1 || value.values.length > KEY_PARTS_LIMIT) {
      fail();
    }
    const items: string[] = [];
    for (const part of value.values) {
      if (typeof part !== 'string' || !SIMPLE_IDENTIFIER_PATTERN.test(part)) fail();
      items.push(part);
    }
    return items;
  }
  if (value.kind === 'sql-expression' || value.kind === 'unresolved-macro') {
    if (!validRaw(value.raw)) fail();
    return null;
  }
  if (value.kind === 'missing') return null;
  return fail();
};

const normalizeInventory = (
  value: unknown,
): {
  readonly complete: boolean;
  readonly entries: Map<string, NormalizedEntry>;
} => {
  if (
    !record(value) ||
    typeof value.complete !== 'boolean' ||
    !dense(value.snapshots) ||
    value.snapshots.length > SNAPSHOT_LIMIT
  ) {
    fail();
  }
  const entries = new Map<string, NormalizedEntry>();
  for (const item of value.snapshots) {
    if (
      !record(item) ||
      !validId(item.unique_id) ||
      !validId(item.name) ||
      !validId(item.package_name) ||
      !validSource(item.source) ||
      entries.has(item.unique_id)
    ) {
      fail();
    }
    const strategy = item.strategy ?? null;
    if (strategy !== null && (typeof strategy !== 'string' || !STRATEGY_PATTERN.test(strategy))) {
      fail();
    }
    entries.set(item.unique_id, {
      unique_id: item.unique_id,
      name: item.name,
      package_name: item.package_name,
      strategy,
      key: normalizeKey(item.unique_key),
      source: { file: item.source.file, line: item.source.line },
    });
  }
  return { complete: value.complete, entries };
};

const multisetCounts = (values: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
};

const diffMultiset = (
  base: Map<string, number>,
  target: Map<string, number>,
): readonly string[] => {
  const result: string[] = [];
  for (const [value, count] of [...target.entries()].sort(([a], [b]) => compareText(a, b))) {
    const extra = count - (base.get(value) ?? 0);
    for (let index = 0; index < extra; index++) result.push(value);
  }
  return result;
};

const sharedOrderDiffers = (before: readonly string[], after: readonly string[]): boolean => {
  const beforeCounts = multisetCounts(before);
  const afterCounts = multisetCounts(after);
  const shared = new Map<string, number>();
  for (const [value, count] of beforeCounts) {
    const common = Math.min(count, afterCounts.get(value) ?? 0);
    if (common > 0) shared.set(value, common);
  }
  const project = (values: readonly string[]): string[] => {
    const remaining = new Map(shared);
    const projected: string[] = [];
    for (const value of values) {
      const left = remaining.get(value) ?? 0;
      if (left > 0) {
        projected.push(value);
        remaining.set(value, left - 1);
      }
    }
    return projected;
  };
  const left = project(before);
  const right = project(after);
  return left.some((value, index) => value !== right[index]);
};

const inventoryChange = (entry: NormalizedEntry): DbtSnapshotInventoryChange => ({
  unique_id: entry.unique_id,
  name: entry.name,
  package_name: entry.package_name,
  source: { ...entry.source },
  evidenceLevel: 'model_inferred',
});

/** Compares complete decoded dbt snapshot inventories by exact unique_id for unique_key drift. */
export function checkDbtSnapshotKeyDrift(
  input: DbtSnapshotKeyDriftInput,
): DbtSnapshotKeyDriftReport {
  if (!record(input)) fail();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);

  const diagnostics: DbtSnapshotKeyDriftDiagnostic[] = [];
  if (!before.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'before' });
  if (!after.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'after' });
  if (diagnostics.length > 0) {
    return {
      validatorVersion: DBT_SNAPSHOT_KEY_DRIFT_VERSION,
      evidenceLevel: 'model_inferred',
      inventoryComplete: false,
      observations: [],
      removed: [],
      added: [],
      diagnostics,
    };
  }

  const observations: DbtSnapshotKeyDriftObservation[] = [];
  const removed: DbtSnapshotInventoryChange[] = [];
  const added: DbtSnapshotInventoryChange[] = [];

  for (const unique_id of [...before.entries.keys()].sort(compareText)) {
    const prev = before.entries.get(unique_id)!;
    const next = after.entries.get(unique_id);
    if (!next) {
      removed.push(inventoryChange(prev));
      continue;
    }

    if (prev.key === null || next.key === null) {
      observations.push({
        unique_id,
        name: next.name,
        package_name: next.package_name,
        status: 'unknown-configuration',
        beforeKey: prev.key ? [...prev.key] : null,
        afterKey: next.key ? [...next.key] : null,
        addedComponents: [],
        removedComponents: [],
        reordered: false,
        beforeStrategy: prev.strategy,
        afterStrategy: next.strategy,
        beforeSource: { ...prev.source },
        afterSource: { ...next.source },
        evidenceLevel: 'model_inferred',
      });
      continue;
    }

    const prevCounts = multisetCounts(prev.key);
    const nextCounts = multisetCounts(next.key);
    const addedComponents = diffMultiset(prevCounts, nextCounts);
    const removedComponents = diffMultiset(nextCounts, prevCounts);
    const reordered = sharedOrderDiffers(prev.key, next.key);

    let status: DbtSnapshotKeyDriftStatus;
    if (addedComponents.length > 0 || removedComponents.length > 0) status = 'components-changed';
    else if (reordered) status = 'reordered';
    else status = 'unchanged';

    observations.push({
      unique_id,
      name: next.name,
      package_name: next.package_name,
      status,
      beforeKey: [...prev.key],
      afterKey: [...next.key],
      addedComponents,
      removedComponents,
      reordered,
      beforeStrategy: prev.strategy,
      afterStrategy: next.strategy,
      beforeSource: { ...prev.source },
      afterSource: { ...next.source },
      evidenceLevel: 'model_inferred',
    });
  }

  for (const unique_id of [...after.entries.keys()].sort(compareText)) {
    if (!before.entries.has(unique_id)) {
      added.push(inventoryChange(after.entries.get(unique_id)!));
    }
  }

  return {
    validatorVersion: DBT_SNAPSHOT_KEY_DRIFT_VERSION,
    evidenceLevel: 'model_inferred',
    inventoryComplete: true,
    observations,
    removed,
    added,
    diagnostics,
  };
}
