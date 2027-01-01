/** Detects classified logical source columns rebound to another physical column. */
export const DBT_SOURCE_COLUMN_REBINDING_VERSION = '1.0.0';

const SOURCE_LIMIT = 5000;
const MODEL_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const EDGE_LIMIT = 20000;
const CLASSIFICATION_LIMIT = 20000;
const VALUE_LIMIT = 512;

export interface DbtSourceColumnBinding {
  readonly name: string;
  /** Caller-resolved physical column identity within the source relation. */
  readonly physical_name?: string | null;
  /** Omitted when classification extraction was unavailable. */
  readonly classification_ids?: readonly string[];
}

export interface DbtSourceColumnRecord {
  readonly unique_id: string;
  /** Caller-resolved identity of the physical relation, used only for equality. */
  readonly relation_identity?: string | null;
  readonly resolved?: boolean;
  readonly columns: readonly DbtSourceColumnBinding[];
}

export interface DbtSourceColumnModel {
  readonly unique_id: string;
  readonly columns: readonly string[];
}

export interface DbtSourceColumnEdge {
  readonly from_source_id?: string;
  readonly from_model_id?: string;
  readonly from_column_name: string;
  readonly to_model_id: string;
  readonly to_column_name: string;
  readonly resolved: boolean;
}

export interface DbtSourceColumnRebindingInventory {
  readonly complete: boolean;
  readonly sources: readonly DbtSourceColumnRecord[];
  readonly models: readonly DbtSourceColumnModel[];
  readonly column_edges: readonly DbtSourceColumnEdge[];
}

export interface DbtSourceColumnRebindingFinding {
  readonly source_id: string;
  readonly column_name: string;
  readonly classification_id: string;
  readonly consumer_id: string;
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSourceColumnRebindingDiagnostic {
  readonly code:
    | 'incomplete-inventory'
    | 'unresolved-source-binding'
    | 'unavailable-classification-metadata'
    | 'incomplete-column-lineage';
  readonly side?: 'base' | 'head';
  readonly source_id?: string;
  readonly column_name?: string;
  readonly consumer_id?: string;
}

interface IndexedInventory {
  readonly sources: Map<string, Map<string, DbtSourceColumnBinding>>;
  readonly models: Map<string, Set<string>>;
  readonly edges: Map<string, DbtSourceColumnEdge[]>;
}

const invalid = () => new Error('invalid dbt source column rebinding input');
const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= VALUE_LIMIT;
const validId = (value: unknown): value is string =>
  validText(value) && /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const coord = (modelId: string, column: string) => `${modelId}\0${column}`;

function indexInventory(value: unknown): { complete: boolean; index: IndexedInventory } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const inventory = value as Record<string, unknown>;
  if (
    typeof inventory['complete'] !== 'boolean' ||
    !Array.isArray(inventory['sources']) ||
    inventory['sources'].length > SOURCE_LIMIT ||
    !Array.isArray(inventory['models']) ||
    inventory['models'].length > MODEL_LIMIT ||
    !Array.isArray(inventory['column_edges']) ||
    inventory['column_edges'].length > EDGE_LIMIT
  )
    throw invalid();
  const sources = new Map<string, Map<string, DbtSourceColumnBinding>>();
  let columns = 0;
  let classifications = 0;
  for (const item of inventory['sources']) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid();
    const record = item as Record<string, unknown>;
    const id = record['unique_id'];
    if (!validId(id) || sources.has(id) || !Array.isArray(record['columns'])) throw invalid();
    if (record['resolved'] !== undefined && typeof record['resolved'] !== 'boolean')
      throw invalid();
    if (
      record['relation_identity'] !== undefined &&
      record['relation_identity'] !== null &&
      !validText(record['relation_identity'])
    )
      throw invalid();
    const indexed = new Map<string, DbtSourceColumnBinding>();
    for (const rawColumn of record['columns']) {
      if (!rawColumn || typeof rawColumn !== 'object' || Array.isArray(rawColumn)) throw invalid();
      const column = rawColumn as Record<string, unknown>;
      const name = column['name'];
      if (!validText(name) || indexed.has(name) || ++columns > COLUMN_LIMIT) throw invalid();
      const physical = column['physical_name'];
      if (physical !== undefined && physical !== null && !validText(physical)) throw invalid();
      const ids = column['classification_ids'];
      if (ids !== undefined) {
        if (!Array.isArray(ids)) throw invalid();
        for (const classificationId of ids) {
          if (!validId(classificationId) || ++classifications > CLASSIFICATION_LIMIT)
            throw invalid();
        }
      }
      indexed.set(name, column as unknown as DbtSourceColumnBinding);
    }
    sources.set(id, indexed);
  }
  const models = new Map<string, Set<string>>();
  for (const item of inventory['models']) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid();
    const model = item as Record<string, unknown>;
    if (
      !validId(model['unique_id']) ||
      models.has(model['unique_id']) ||
      !Array.isArray(model['columns'])
    )
      throw invalid();
    const names = new Set<string>();
    for (const name of model['columns']) {
      if (!validText(name) || names.has(name) || ++columns > COLUMN_LIMIT) throw invalid();
      names.add(name);
    }
    models.set(model['unique_id'], names);
  }
  const edges = new Map<string, DbtSourceColumnEdge[]>();
  for (const raw of inventory['column_edges']) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid();
    const edge = raw as unknown as DbtSourceColumnEdge;
    const sourceEdge = edge.from_source_id !== undefined;
    if (
      sourceEdge === (edge.from_model_id !== undefined) ||
      (sourceEdge ? !sources.has(edge.from_source_id!) : !models.has(edge.from_model_id!)) ||
      !validText(edge.from_column_name) ||
      !models.has(edge.to_model_id) ||
      !models.get(edge.to_model_id)!.has(edge.to_column_name) ||
      typeof edge.resolved !== 'boolean'
    )
      throw invalid();
    if (sourceEdge && !sources.get(edge.from_source_id!)!.has(edge.from_column_name))
      throw invalid();
    if (!sourceEdge && !models.get(edge.from_model_id!)!.has(edge.from_column_name))
      throw invalid();
    if (!edge.resolved) continue;
    const key = sourceEdge
      ? coord(`source:${edge.from_source_id}`, edge.from_column_name)
      : coord(edge.from_model_id!, edge.from_column_name);
    const list = edges.get(key) ?? [];
    list.push(edge);
    edges.set(key, list);
  }
  for (const list of edges.values())
    list.sort(
      (a, b) =>
        compare(a.to_model_id, b.to_model_id) || compare(a.to_column_name, b.to_column_name),
    );
  return { complete: inventory['complete'], index: { sources, models, edges } };
}

/** Compare two caller-supplied dbt snapshots without reading warehouse data or values. */
export function compareDbtSourceColumnRebinding(input: {
  readonly base: DbtSourceColumnRebindingInventory;
  readonly head: DbtSourceColumnRebindingInventory;
}): {
  readonly validatorVersion: typeof DBT_SOURCE_COLUMN_REBINDING_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSourceColumnRebindingFinding[];
  readonly diagnostics: readonly DbtSourceColumnRebindingDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw invalid();
  const base = indexInventory(input.base);
  const head = indexInventory(input.head);
  const diagnostics: DbtSourceColumnRebindingDiagnostic[] = [];
  if (!base.complete || !head.complete) {
    if (!base.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'base' });
    if (!head.complete) diagnostics.push({ code: 'incomplete-inventory', side: 'head' });
    return {
      validatorVersion: DBT_SOURCE_COLUMN_REBINDING_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      diagnostics,
    };
  }
  const findings: DbtSourceColumnRebindingFinding[] = [];
  const diagnosticKeys = new Set<string>();
  for (const sourceId of [...head.index.sources.keys()].sort(compare)) {
    const before = base.index.sources.get(sourceId);
    const after = head.index.sources.get(sourceId);
    if (!before || !after) continue;
    for (const columnName of [...after.keys()].sort(compare)) {
      const oldColumn = before.get(columnName);
      const newColumn = after.get(columnName)!;
      if (!oldColumn) continue;
      if (!oldColumn.classification_ids || !newColumn.classification_ids) {
        diagnostics.push({
          code: 'unavailable-classification-metadata',
          source_id: sourceId,
          column_name: columnName,
        });
        continue;
      }
      const labels = [...new Set(newColumn.classification_ids)]
        .sort(compare)
        .filter((id) => oldColumn.classification_ids!.includes(id));
      if (!labels.length) continue;
      const baseRecord = input.base.sources.find((s) => s.unique_id === sourceId);
      const headRecord = input.head.sources.find((s) => s.unique_id === sourceId);
      if (
        oldColumn.physical_name === null ||
        oldColumn.physical_name === undefined ||
        newColumn.physical_name === null ||
        newColumn.physical_name === undefined ||
        baseRecord?.resolved === false ||
        headRecord?.resolved === false ||
        baseRecord?.relation_identity === null ||
        baseRecord?.relation_identity === undefined ||
        headRecord?.relation_identity === null ||
        headRecord?.relation_identity === undefined
      ) {
        const key = `${sourceId}\0${columnName}`;
        if (!diagnosticKeys.has(key)) {
          diagnosticKeys.add(key);
          diagnostics.push({
            code: 'unresolved-source-binding',
            source_id: sourceId,
            column_name: columnName,
          });
        }
        continue;
      }
      const oldRelation = baseRecord!.relation_identity;
      const newRelation = headRecord!.relation_identity;
      if (oldRelation !== newRelation || oldColumn.physical_name === newColumn.physical_name)
        continue;
      for (const unresolved of input.head.column_edges) {
        if (
          unresolved.resolved === false &&
          unresolved.from_source_id === sourceId &&
          unresolved.from_column_name === columnName
        )
          diagnostics.push({
            code: 'incomplete-column-lineage',
            source_id: sourceId,
            column_name: columnName,
          });
      }
      const start = coord(`source:${sourceId}`, columnName);
      const queue: { key: string; path: string[] }[] = [
        { key: start, path: [`${sourceId}.${columnName}`] },
      ];
      const visited = new Set<string>();
      const reportedConsumers = new Set<string>();
      for (let cursor = 0; cursor < queue.length; cursor++) {
        if (visited.size >= EDGE_LIMIT) break;
        const current = queue[cursor]!;
        if (visited.has(current.key)) continue;
        visited.add(current.key);
        const modelId = current.key.slice(0, current.key.indexOf('\0'));
        if (
          !modelId.startsWith('source:') &&
          !reportedConsumers.has(modelId) &&
          base.index.models.has(modelId) &&
          head.index.models.has(modelId)
        ) {
          reportedConsumers.add(modelId);
          for (const classificationId of labels)
            findings.push({
              source_id: sourceId,
              column_name: columnName,
              classification_id: classificationId,
              consumer_id: modelId,
              witness: current.path,
              evidenceLevel: 'model_inferred',
            });
        }
        for (const edge of head.index.edges.get(current.key) ?? []) {
          const next = coord(edge.to_model_id, edge.to_column_name);
          if (!visited.has(next))
            queue.push({
              key: next,
              path: [...current.path, `${edge.to_model_id}.${edge.to_column_name}`],
            });
        }
      }
    }
  }
  findings.sort(
    (a, b) =>
      compare(a.source_id, b.source_id) ||
      compare(a.column_name, b.column_name) ||
      compare(a.classification_id, b.classification_id) ||
      compare(a.consumer_id, b.consumer_id),
  );
  diagnostics.sort(
    (a, b) =>
      compare(a.source_id ?? '', b.source_id ?? '') ||
      compare(a.column_name ?? '', b.column_name ?? '') ||
      compare(a.side ?? '', b.side ?? '') ||
      compare(a.code, b.code),
  );
  return {
    validatorVersion: DBT_SOURCE_COLUMN_REBINDING_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}
