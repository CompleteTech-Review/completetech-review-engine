const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const DECLARATION_LIMIT = 10000;
const KEY_MEMBER_LIMIT = 20000;
const NAME_LIMIT = 512;

export interface DbtModelKeyDeclaration {
  readonly level: 'column' | 'table';
  /** One member for a column declaration; one or more for a table declaration. */
  readonly columns: readonly string[];
  readonly enforced: boolean;
  readonly location: { readonly line: number };
}

export interface DbtModelContractModel {
  readonly uniqueId: string;
  readonly metadataState: 'available' | 'unavailable';
  readonly columns: readonly string[];
  readonly declarations: readonly DbtModelKeyDeclaration[];
}

export interface DbtModelContractInventory {
  readonly complete: boolean;
  readonly models: readonly DbtModelContractModel[];
}

export type DbtModelContractUncomparable =
  | { readonly reason: 'incomplete-base-coverage' }
  | { readonly reason: 'incomplete-head-coverage' }
  | { readonly modelId: string; readonly reason: 'metadata-unavailable' }
  | { readonly modelId: string; readonly reason: 'conflicting-declarations' }
  | { readonly modelId: string; readonly reason: 'missing-column-inventory' }
  | {
      readonly modelId: string;
      readonly columnName: string;
      readonly reason: 'key-column-missing';
    };

export interface DbtModelContractGrainChange {
  readonly modelId: string;
  readonly addedColumns: readonly string[];
  readonly removedColumns: readonly string[];
  readonly baseLocations: readonly number[];
  readonly headLocations: readonly number[];
}

/** Compare caller-normalized enforced primary-key member sets for retained dbt model IDs. */
export function compareDbtModelContractGrain(input: {
  readonly base: DbtModelContractInventory;
  readonly head: DbtModelContractInventory;
}): {
  readonly changes: readonly DbtModelContractGrainChange[];
  readonly uncomparable: readonly DbtModelContractUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt model contract inventory');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const nameOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let columnCount = 0;
  let declarationCount = 0;
  let keyMemberCount = 0;
  const validate = (inventory: DbtModelContractInventory) => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.models) ||
      inventory.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, DbtModelContractModel>();
    for (const model of inventory.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !idOk(model.uniqueId) ||
        models.has(model.uniqueId) ||
        !['available', 'unavailable'].includes(model.metadataState) ||
        !Array.isArray(model.columns) ||
        !Array.isArray(model.declarations)
      )
        throw invalid();
      const columns = new Set<string>();
      for (const column of model.columns) {
        if (!nameOk(column) || columns.has(column)) throw invalid();
        if (++columnCount > COLUMN_LIMIT) throw invalid();
        columns.add(column);
      }
      for (const declaration of model.declarations) {
        if (
          !declaration ||
          typeof declaration !== 'object' ||
          Array.isArray(declaration) ||
          !['column', 'table'].includes(declaration.level) ||
          !Array.isArray(declaration.columns) ||
          typeof declaration.enforced !== 'boolean' ||
          !declaration.location ||
          typeof declaration.location !== 'object' ||
          !Number.isSafeInteger(declaration.location.line) ||
          declaration.location.line < 1 ||
          declaration.columns.length === 0 ||
          (declaration.level === 'column' && declaration.columns.length !== 1)
        )
          throw invalid();
        if (++declarationCount > DECLARATION_LIMIT) throw invalid();
        const members = new Set<string>();
        for (const column of declaration.columns) {
          if (!nameOk(column) || members.has(column)) throw invalid();
          if (++keyMemberCount > KEY_MEMBER_LIMIT) throw invalid();
          members.add(column);
        }
      }
      models.set(model.uniqueId, model);
    }
    return models;
  };
  const base = validate(input.base);
  const head = validate(input.head);
  if (!input.base.complete)
    return {
      changes: [],
      uncomparable: [{ reason: 'incomplete-base-coverage' }],
      evidenceLevel: 'model_inferred',
    };
  if (!input.head.complete)
    return {
      changes: [],
      uncomparable: [{ reason: 'incomplete-head-coverage' }],
      evidenceLevel: 'model_inferred',
    };

  const changes: DbtModelContractGrainChange[] = [];
  const uncomparable: DbtModelContractUncomparable[] = [];
  for (const modelId of [...base.keys()].sort()) {
    const before = base.get(modelId)!;
    const after = head.get(modelId);
    if (!after) continue;
    if (before.metadataState === 'unavailable' || after.metadataState === 'unavailable') {
      uncomparable.push({ modelId, reason: 'missing-column-inventory' });
      continue;
    }
    const enforcedMembers = (model: DbtModelContractModel) =>
      model.declarations.filter((declaration) => declaration.enforced);
    const beforeDeclarations = enforcedMembers(before);
    const afterDeclarations = enforcedMembers(after);
    // An unenforced key does not provide evidence about enforced model grain.
    if (!beforeDeclarations.length || !afterDeclarations.length) continue;
    const resolve = (model: DbtModelContractModel, declarations: DbtModelKeyDeclaration[]) => {
      const byLevel = new Map<'column' | 'table', Set<string>>();
      for (const declaration of declarations) {
        const members = byLevel.get(declaration.level) ?? new Set<string>();
        declaration.columns.forEach((name) => members.add(name));
        byLevel.set(declaration.level, members);
      }
      const sets = [...byLevel.values()];
      const first = sets[0]!;
      if (
        sets.some(
          (members) => members.size !== first.size || [...first].some((name) => !members.has(name)),
        )
      )
        return null;
      const missingColumn = [...first].sort().find((name) => !model.columns.includes(name));
      if (missingColumn) return { missingColumn };
      return first;
    };
    const oldSet = resolve(before, beforeDeclarations);
    const newSet = resolve(after, afterDeclarations);
    if (oldSet === null || newSet === null) {
      uncomparable.push({ modelId, reason: 'conflicting-declarations' });
      continue;
    }
    if ('missingColumn' in oldSet || 'missingColumn' in newSet) {
      const columnName = 'missingColumn' in oldSet ? oldSet.missingColumn : newSet.missingColumn;
      uncomparable.push({ modelId, columnName, reason: 'key-column-missing' });
      continue;
    }
    const addedColumns = [...newSet].filter((name) => !oldSet.has(name)).sort();
    const removedColumns = [...oldSet].filter((name) => !newSet.has(name)).sort();
    if (addedColumns.length || removedColumns.length)
      changes.push({
        modelId,
        addedColumns,
        removedColumns,
        baseLocations: [
          ...new Set(beforeDeclarations.map((declaration) => declaration.location.line)),
        ].sort((a, b) => a - b),
        headLocations: [
          ...new Set(afterDeclarations.map((declaration) => declaration.location.line)),
        ].sort((a, b) => a - b),
      });
  }
  return { changes, uncomparable, evidenceLevel: 'model_inferred' };
}
