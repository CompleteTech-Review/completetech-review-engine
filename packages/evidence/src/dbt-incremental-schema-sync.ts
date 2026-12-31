const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const NAME_LIMIT = 512;

export interface DbtIncrementalSchemaModel {
  readonly uniqueId: string;
  readonly materialized: 'incremental' | 'table' | 'view' | 'ephemeral' | 'other';
  readonly fullRefreshOnly: boolean;
  /** Effective value resolved by the caller, including project/model overrides. */
  readonly onSchemaChange: 'ignore' | 'fail' | 'append_new_columns' | 'sync_all_columns';
  /** Projected output columns extracted by the caller. */
  readonly outputColumns: readonly string[];
}

export interface DbtIncrementalSchemaManifest {
  readonly models: readonly DbtIncrementalSchemaModel[];
}

export interface DbtDestinationColumnInventory {
  /** False means the listed columns are known but the inventory may omit others. */
  readonly complete: boolean;
  readonly models: readonly {
    readonly uniqueId: string;
    readonly columns: readonly string[];
  }[];
}

export interface DbtIncrementalSchemaSyncFinding {
  readonly modelId: string;
  readonly columnName: string;
  readonly beforeOnSchemaChange: DbtIncrementalSchemaModel['onSchemaChange'];
  readonly afterOnSchemaChange: 'sync_all_columns';
  readonly evidenceLevel: 'model_inferred';
}

export type DbtIncrementalSchemaSyncUncomparable =
  | { readonly modelId: string; readonly reason: 'ambiguous-model-identity' }
  | { readonly modelId: string; readonly reason: 'ambiguous-column-identity' }
  | { readonly modelId: string; readonly reason: 'output-columns-unavailable' }
  | { readonly modelId: string; readonly reason: 'destination-inventory-unavailable' };

/** Compare supplied dbt metadata only; this helper never reads SQL or executes dbt. */
export function compareDbtIncrementalSchemaSync(input: {
  readonly before: DbtIncrementalSchemaManifest;
  readonly after: DbtIncrementalSchemaManifest;
  readonly destinations: DbtDestinationColumnInventory;
}): {
  readonly findings: readonly DbtIncrementalSchemaSyncFinding[];
  readonly uncomparable: readonly DbtIncrementalSchemaSyncUncomparable[];
  readonly destinationInventoryComplete: boolean;
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt incremental schema sync input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const columnOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= NAME_LIMIT;
  const normalize = (value: string) => value.toLowerCase();
  if (!input || typeof input !== 'object' || !input.before || !input.after || !input.destinations)
    throw invalid();
  let columnCount = 0;
  const validateManifest = (manifest: DbtIncrementalSchemaManifest) => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      !Array.isArray(manifest.models) ||
      manifest.models.length > MODEL_LIMIT
    )
      throw invalid();
    const models = new Map<string, DbtIncrementalSchemaModel>();
    const ambiguous = new Set<string>();
    const ambiguousColumns = new Set<string>();
    const incremental = new Set<string>();
    const sync = new Set<string>();
    for (const model of manifest.models) {
      if (
        !model ||
        typeof model !== 'object' ||
        Array.isArray(model) ||
        !idOk(model.uniqueId) ||
        typeof model.fullRefreshOnly !== 'boolean' ||
        !['incremental', 'table', 'view', 'ephemeral', 'other'].includes(model.materialized) ||
        !['ignore', 'fail', 'append_new_columns', 'sync_all_columns'].includes(
          model.onSchemaChange,
        ) ||
        !Array.isArray(model.outputColumns)
      )
        throw invalid();
      const id = normalize(model.uniqueId);
      if (model.materialized === 'incremental') incremental.add(id);
      if (model.onSchemaChange === 'sync_all_columns') sync.add(id);
      if (models.has(id)) ambiguous.add(id);
      else models.set(id, model);
      const seen = new Set<string>();
      for (const name of model.outputColumns) {
        if (!columnOk(name)) throw invalid();
        if (seen.has(normalize(name))) ambiguousColumns.add(id);
        seen.add(normalize(name));
        if (++columnCount > COLUMN_LIMIT) throw invalid();
      }
    }
    return { models, ambiguous, ambiguousColumns, incremental, sync };
  };
  const before = validateManifest(input.before);
  const after = validateManifest(input.after);
  const destinations = input.destinations;
  if (
    typeof destinations.complete !== 'boolean' ||
    !Array.isArray(destinations.models) ||
    destinations.models.length > MODEL_LIMIT
  )
    throw invalid();
  const targetModels = new Map<string, Map<string, string>>();
  const targetAmbiguous = new Set<string>();
  const targetAmbiguousColumns = new Set<string>();
  for (const model of destinations.models) {
    if (
      !model ||
      typeof model !== 'object' ||
      Array.isArray(model) ||
      !idOk(model.uniqueId) ||
      !Array.isArray(model.columns)
    )
      throw invalid();
    const id = normalize(model.uniqueId);
    if (targetModels.has(id)) targetAmbiguous.add(id);
    const columns = new Map<string, string>();
    for (const name of model.columns) {
      if (!columnOk(name)) throw invalid();
      if (columns.has(normalize(name))) targetAmbiguousColumns.add(id);
      else columns.set(normalize(name), name);
      if (++columnCount > COLUMN_LIMIT) throw invalid();
    }
    if (!targetModels.has(id)) targetModels.set(id, columns);
  }

  const findings: DbtIncrementalSchemaSyncFinding[] = [];
  const uncomparable: DbtIncrementalSchemaSyncUncomparable[] = [];
  const ids = new Set([...before.models.keys(), ...after.models.keys(), ...targetModels.keys()]);
  for (const id of [...ids].sort()) {
    const current = after.models.get(id);
    const previous = before.models.get(id);
    if (
      (before.ambiguous.has(id) || after.ambiguous.has(id) || targetAmbiguous.has(id)) &&
      (after.sync.has(id) || before.incremental.has(id))
    ) {
      uncomparable.push({ modelId: id, reason: 'ambiguous-model-identity' });
      continue;
    }
    if (
      !previous ||
      !current ||
      current.materialized !== 'incremental' ||
      previous.materialized !== 'incremental' ||
      current.fullRefreshOnly ||
      previous.fullRefreshOnly ||
      current.onSchemaChange !== 'sync_all_columns'
    )
      continue;
    if (
      before.ambiguousColumns.has(id) ||
      after.ambiguousColumns.has(id) ||
      targetAmbiguousColumns.has(id)
    ) {
      uncomparable.push({ modelId: current.uniqueId, reason: 'ambiguous-column-identity' });
      continue;
    }
    if (!targetModels.has(id)) {
      if (!destinations.complete)
        uncomparable.push({
          modelId: current.uniqueId,
          reason: 'destination-inventory-unavailable',
        });
      continue;
    }
    const oldColumns = new Set(previous.outputColumns.map(normalize));
    const newColumns = new Set(current.outputColumns.map(normalize));
    const destinationColumns = targetModels.get(id)!;
    // A listed destination column is evidence even when the overall inventory is partial.
    const missing = [...destinationColumns.keys()].filter(
      (name) => oldColumns.has(name) && !newColumns.has(name),
    );
    // Keep only columns whose projected output is being removed or is already absent in sync mode.
    for (const normalizedName of missing.sort()) {
      const name = destinationColumns.get(normalizedName)!;
      findings.push({
        modelId: current.uniqueId,
        columnName: name,
        beforeOnSchemaChange: previous.onSchemaChange,
        afterOnSchemaChange: 'sync_all_columns',
        evidenceLevel: 'model_inferred',
      });
    }
  }
  findings.sort(
    (a, b) => a.modelId.localeCompare(b.modelId) || a.columnName.localeCompare(b.columnName),
  );
  uncomparable.sort(
    (a, b) => a.modelId.localeCompare(b.modelId) || a.reason.localeCompare(b.reason),
  );
  return {
    findings,
    uncomparable,
    destinationInventoryComplete: destinations.complete,
    evidenceLevel: 'model_inferred',
  };
}
