const SOURCE_LIMIT = 5000;
const SOURCE_COLUMN_LIMIT = 20000;
const MODEL_COLUMN_LIMIT = 20000;
const LABEL_LIMIT = 20000;
const LINEAGE_LIMIT = 20000;
const TEXT_LIMIT = 512;

export interface DbtSourceColumnClassification {
  readonly name: string;
  /** Effective labels after caller-side dbt configuration resolution. */
  readonly labels?: readonly { readonly id: string; readonly origin: 'explicit' | 'inherited' }[];
}
export interface DbtSourceColumnNode {
  readonly unique_id: string;
  readonly package_name: string;
  readonly inheritance: 'resolved' | 'unavailable';
  readonly columns: readonly DbtSourceColumnClassification[];
}
export interface DbtSourceColumnInventory {
  readonly complete: boolean;
  readonly sources: readonly DbtSourceColumnNode[];
}
export interface DbtSourceColumnLineage {
  readonly source_id: string;
  readonly source_column: string;
  readonly model_id: string;
  readonly model_column: string;
}
export interface DbtSourceColumnModelColumn {
  readonly model_id: string;
  readonly column: string;
  /** Independently extracted model-column labels; absence is unknown. */
  readonly labels?: readonly string[];
}
export interface DbtSourceColumnLoss {
  readonly sourceId: string;
  readonly sourceColumn: string;
  readonly label: string;
  readonly origin: 'explicit' | 'inherited';
  readonly consumers: readonly {
    readonly modelId: string;
    readonly modelColumn: string;
    readonly downstreamClassification: 'retained' | 'not-retained' | 'unknown';
  }[];
  readonly evidenceLevel: 'model_inferred';
}
export type DbtSourceColumnClassificationDiagnostic =
  | { readonly code: 'incomplete-base-inventory' }
  | { readonly code: 'incomplete-head-inventory' }
  | { readonly code: 'incomplete-base-lineage' }
  | { readonly code: 'incomplete-head-lineage' }
  | { readonly code: 'inheritance-unavailable'; readonly sourceId: string }
  | { readonly code: 'removed-source'; readonly sourceId: string }
  | { readonly code: 'missing-source-column'; readonly sourceId: string; readonly column: string }
  | {
      readonly code: 'unknown-downstream-classification';
      readonly modelId: string;
      readonly column: string;
    };

/** Compare normalized source-column labels through caller-supplied direct column lineage. */
export function compareDbtSourceColumnClassification(input: {
  readonly base: DbtSourceColumnInventory;
  readonly head: DbtSourceColumnInventory;
  readonly baseLineageComplete: boolean;
  readonly headLineageComplete: boolean;
  readonly baseLineage: readonly DbtSourceColumnLineage[];
  readonly headLineage: readonly DbtSourceColumnLineage[];
  readonly baseModelColumns: readonly DbtSourceColumnModelColumn[];
  readonly headModelColumns: readonly DbtSourceColumnModelColumn[];
}): {
  readonly losses: readonly DbtSourceColumnLoss[];
  readonly diagnostics: readonly DbtSourceColumnClassificationDiagnostic[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt source column classification input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= TEXT_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(v) &&
    v.split('/').every((part) => part && part !== '.' && part !== '..');
  const nameOk = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= TEXT_LIMIT;
  if (!input || typeof input !== 'object') throw invalid();
  let sourceColumns = 0;
  let labels = 0;
  const inventory = (value: DbtSourceColumnInventory) => {
    if (
      !value ||
      typeof value !== 'object' ||
      typeof value.complete !== 'boolean' ||
      !Array.isArray(value.sources) ||
      value.sources.length > SOURCE_LIMIT
    )
      throw invalid();
    const map = new Map<string, Map<string, Map<string, 'explicit' | 'inherited'> | null>>();
    for (const source of value.sources) {
      if (
        !source ||
        typeof source !== 'object' ||
        Array.isArray(source) ||
        !idOk(source.unique_id) ||
        !idOk(source.package_name) ||
        !source.unique_id.startsWith(`source.${source.package_name}.`) ||
        map.has(source.unique_id) ||
        !['resolved', 'unavailable'].includes(source.inheritance) ||
        !Array.isArray(source.columns)
      )
        throw invalid();
      const columns = new Map<string, Map<string, 'explicit' | 'inherited'> | null>();
      for (const column of source.columns) {
        if (
          !column ||
          typeof column !== 'object' ||
          Array.isArray(column) ||
          !nameOk(column.name) ||
          columns.has(column.name) ||
          ++sourceColumns > SOURCE_COLUMN_LIMIT
        )
          throw invalid();
        if (source.inheritance === 'unavailable') {
          if (column.labels !== undefined) throw invalid();
          columns.set(column.name, null);
          continue;
        }
        if (!Array.isArray(column.labels)) throw invalid();
        const effective = new Map<string, 'explicit' | 'inherited'>();
        for (const entry of column.labels) {
          if (
            !entry ||
            typeof entry !== 'object' ||
            Array.isArray(entry) ||
            !idOk(entry.id) ||
            !['explicit', 'inherited'].includes(entry.origin) ||
            ++labels > LABEL_LIMIT
          )
            throw invalid();
          const prior = effective.get(entry.id);
          if (prior && prior !== entry.origin) throw invalid();
          effective.set(entry.id, entry.origin);
        }
        columns.set(column.name, effective);
      }
      map.set(source.unique_id, columns);
    }
    return map;
  };
  const lineage = (entries: readonly DbtSourceColumnLineage[]) => {
    if (!Array.isArray(entries) || entries.length > LINEAGE_LIMIT) throw invalid();
    const map = new Map<string, Set<string>>();
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        !idOk(entry.source_id) ||
        !nameOk(entry.source_column) ||
        !idOk(entry.model_id) ||
        !nameOk(entry.model_column)
      )
        throw invalid();
      const key = `${entry.source_id}\0${entry.source_column}`;
      const consumer = `${entry.model_id}\0${entry.model_column}`;
      const consumers = map.get(key) ?? new Set<string>();
      if (consumers.has(consumer)) throw invalid();
      consumers.add(consumer);
      map.set(key, consumers);
    }
    return map;
  };
  const modelColumns = (entries: readonly DbtSourceColumnModelColumn[]) => {
    if (!Array.isArray(entries) || entries.length > MODEL_COLUMN_LIMIT) throw invalid();
    const map = new Map<string, Set<string> | null>();
    for (const entry of entries) {
      if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        !idOk(entry.model_id) ||
        !nameOk(entry.column)
      )
        throw invalid();
      const key = `${entry.model_id}\0${entry.column}`;
      if (map.has(key)) throw invalid();
      if (entry.labels === undefined) {
        map.set(key, null);
        continue;
      }
      if (!Array.isArray(entry.labels)) throw invalid();
      const set = new Set<string>();
      for (const label of entry.labels) {
        if (!idOk(label)) throw invalid();
        set.add(label);
      }
      map.set(key, set);
    }
    return map;
  };
  const base = inventory(input.base);
  const head = inventory(input.head);
  if (
    typeof input.baseLineageComplete !== 'boolean' ||
    typeof input.headLineageComplete !== 'boolean'
  )
    throw invalid();
  const beforeLineage = lineage(input.baseLineage);
  const afterLineage = lineage(input.headLineage);
  const beforeModels = modelColumns(input.baseModelColumns);
  const afterModels = modelColumns(input.headModelColumns);
  const diagnostics: DbtSourceColumnClassificationDiagnostic[] = [];
  if (!input.base.complete) diagnostics.push({ code: 'incomplete-base-inventory' });
  if (!input.head.complete) diagnostics.push({ code: 'incomplete-head-inventory' });
  if (!input.baseLineageComplete) diagnostics.push({ code: 'incomplete-base-lineage' });
  if (!input.headLineageComplete) diagnostics.push({ code: 'incomplete-head-lineage' });
  if (
    !input.base.complete ||
    !input.head.complete ||
    !input.baseLineageComplete ||
    !input.headLineageComplete
  )
    return { losses: [], diagnostics, evidenceLevel: 'model_inferred' };
  const losses: DbtSourceColumnLoss[] = [];
  for (const sourceId of [...base.keys()].sort()) {
    const oldColumns = base.get(sourceId)!;
    const newColumns = head.get(sourceId);
    if (!newColumns) {
      diagnostics.push({ code: 'removed-source', sourceId });
      continue;
    }
    for (const [column, oldLabels] of [...oldColumns].sort(([a], [b]) => a.localeCompare(b))) {
      const newLabels = newColumns.get(column);
      if (newLabels === undefined) {
        diagnostics.push({ code: 'missing-source-column', sourceId, column });
        continue;
      }
      if (oldLabels === null || newLabels === null) {
        diagnostics.push({ code: 'inheritance-unavailable', sourceId });
        continue;
      }
      const beforeConsumers = beforeLineage.get(`${sourceId}\0${column}`) ?? new Set<string>();
      const afterConsumers = afterLineage.get(`${sourceId}\0${column}`) ?? new Set<string>();
      const consumerIds = [...new Set([...beforeConsumers, ...afterConsumers])].sort();
      if (consumerIds.length === 0) continue;
      for (const [label, origin] of [...oldLabels].sort(([a], [b]) => a.localeCompare(b))) {
        if (newLabels.has(label)) continue;
        const consumers = consumerIds.map((consumer) => {
          const [modelId, modelColumn] = consumer.split('\0');
          const before = beforeModels.get(consumer);
          const after = afterModels.get(consumer);
          if (before === undefined || after === undefined || before === null || after === null)
            diagnostics.push({
              code: 'unknown-downstream-classification',
              modelId: modelId!,
              column: modelColumn!,
            });
          return {
            modelId: modelId!,
            modelColumn: modelColumn!,
            downstreamClassification:
              before?.has(label) && after?.has(label)
                ? ('retained' as const)
                : before === null || after === null || before === undefined || after === undefined
                  ? ('unknown' as const)
                  : ('not-retained' as const),
          };
        });
        losses.push({
          sourceId,
          sourceColumn: column,
          label,
          origin,
          consumers,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  const uniqueDiagnostics = new Map(diagnostics.map((d) => [JSON.stringify(d), d]));
  return { losses, diagnostics: [...uniqueDiagnostics.values()], evidenceLevel: 'model_inferred' };
}
