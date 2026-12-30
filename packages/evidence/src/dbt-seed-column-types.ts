/** Compares caller-decoded seed metadata; it never reads CSV data or a database. */
const SEED_LIMIT = 5000;
const COLUMN_LIMIT = 20000;
const EDGE_LIMIT = 20000;
const NAME_LIMIT = 512;

export interface DbtSeedColumnTypeRecord {
  readonly name: string;
  /** The caller's normalized type string for an explicit dbt column_types override. */
  readonly normalizedType: string;
}
export interface DbtSeedColumnTypeSeed {
  readonly unique_id: string;
  readonly headerState: 'available' | 'unavailable';
  readonly columns: readonly string[];
  readonly configState: 'available' | 'unavailable';
  readonly columnTypes: readonly DbtSeedColumnTypeRecord[];
}
export interface DbtSeedColumnTypeNode {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
}
export interface DbtSeedColumnTypeManifest {
  readonly complete: boolean;
  readonly seeds: readonly DbtSeedColumnTypeSeed[];
  readonly nodes: readonly DbtSeedColumnTypeNode[];
}
export interface DbtSeedColumnTypeChange {
  readonly seed_id: string;
  readonly column_name: string;
  readonly kind: 'override-removed' | 'normalized-type-changed';
  readonly before_type: string;
  readonly after_type?: string;
  readonly dependent_model_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export type DbtSeedColumnTypeUncomparable =
  | { readonly reason: 'incomplete-base-coverage' }
  | { readonly reason: 'incomplete-head-coverage' }
  | {
      readonly seed_id: string;
      readonly column_name?: string;
      readonly reason: 'header-unavailable';
    }
  | { readonly seed_id: string; readonly reason: 'config-unavailable' }
  | { readonly seed_id: string; readonly column_name: string; readonly reason: 'column-missing' };

/** Compare explicit seed column overrides by full seed identity and resolved header name. */
export function compareDbtSeedColumnTypes(input: {
  readonly before: DbtSeedColumnTypeManifest;
  readonly after: DbtSeedColumnTypeManifest;
}): {
  readonly changes: readonly DbtSeedColumnTypeChange[];
  readonly uncomparable: readonly DbtSeedColumnTypeUncomparable[];
  readonly evidenceLevel: 'model_inferred';
} {
  const invalid = () => new Error('invalid dbt seed column type input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(v) &&
    v.split('/').every((p) => p && p !== '.' && p !== '..');
  const nameOk = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= NAME_LIMIT;
  if (!input || typeof input !== 'object' || !input.before || !input.after) throw invalid();
  let columns = 0;
  let edges = 0;
  const validate = (manifest: DbtSeedColumnTypeManifest) => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      typeof manifest.complete !== 'boolean' ||
      !Array.isArray(manifest.seeds) ||
      manifest.seeds.length > SEED_LIMIT ||
      !Array.isArray(manifest.nodes) ||
      manifest.nodes.length > SEED_LIMIT
    )
      throw invalid();
    const seeds = new Map<
      string,
      { header: Set<string> | null; config: Map<string, string> | null }
    >();
    for (const seed of manifest.seeds) {
      if (
        !seed ||
        typeof seed !== 'object' ||
        Array.isArray(seed) ||
        !idOk(seed.unique_id) ||
        !seed.unique_id.startsWith('seed.') ||
        seeds.has(seed.unique_id) ||
        !['available', 'unavailable'].includes(seed.headerState) ||
        !['available', 'unavailable'].includes(seed.configState) ||
        !Array.isArray(seed.columns) ||
        !Array.isArray(seed.columnTypes)
      )
        throw invalid();
      const header = new Set<string>();
      for (const name of seed.columns) {
        if (!nameOk(name) || header.has(name) || ++columns > COLUMN_LIMIT) throw invalid();
        header.add(name);
      }
      const config = new Map<string, string>();
      for (const entry of seed.columnTypes) {
        if (
          !entry ||
          typeof entry !== 'object' ||
          Array.isArray(entry) ||
          !nameOk(entry.name) ||
          !nameOk(entry.normalizedType) ||
          config.has(entry.name)
        )
          throw invalid();
        config.set(entry.name, entry.normalizedType);
      }
      if (seed.headerState === 'unavailable' && seed.columns.length !== 0) throw invalid();
      if (seed.configState === 'unavailable' && seed.columnTypes.length !== 0) throw invalid();
      if (seed.headerState === 'available' && [...config.keys()].some((name) => !header.has(name)))
        throw invalid();
      seeds.set(seed.unique_id, {
        header: seed.headerState === 'available' ? header : null,
        config: seed.configState === 'available' ? config : null,
      });
    }
    const nodes = new Map<string, DbtSeedColumnTypeNode>();
    for (const node of manifest.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        typeof node.resource_type !== 'string' ||
        !node.resource_type ||
        nodes.has(node.unique_id)
      )
        throw invalid();
      if (node.depends_on !== undefined) {
        if (
          !node.depends_on ||
          typeof node.depends_on !== 'object' ||
          Array.isArray(node.depends_on)
        )
          throw invalid();
        if (node.depends_on.nodes !== undefined) {
          if (
            !Array.isArray(node.depends_on.nodes) ||
            node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
            new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length
          )
            throw invalid();
          edges += node.depends_on.nodes.length;
        }
      }
      if (edges > EDGE_LIMIT) throw invalid();
      nodes.set(node.unique_id, node);
    }
    return { seeds, nodes };
  };
  const before = validate(input.before);
  const after = validate(input.after);
  if (!input.before.complete)
    return {
      changes: [],
      uncomparable: [{ reason: 'incomplete-base-coverage' }],
      evidenceLevel: 'model_inferred',
    };
  if (!input.after.complete)
    return {
      changes: [],
      uncomparable: [{ reason: 'incomplete-head-coverage' }],
      evidenceLevel: 'model_inferred',
    };
  const changes: DbtSeedColumnTypeChange[] = [];
  const uncomparable: DbtSeedColumnTypeUncomparable[] = [];
  for (const seedId of [...before.seeds.keys()].sort()) {
    const old = before.seeds.get(seedId)!;
    const current = after.seeds.get(seedId);
    if (!current) continue;
    if (!old.header || !current.header) {
      uncomparable.push({ seed_id: seedId, reason: 'header-unavailable' });
      continue;
    }
    if (!old.config || !current.config) {
      uncomparable.push({ seed_id: seedId, reason: 'config-unavailable' });
      continue;
    }
    const dependent = new Set<string>();
    for (const node of [...before.nodes.values(), ...after.nodes.values()]) {
      const packageName = seedId.split('.')[1];
      if (
        node.resource_type === 'model' &&
        node.unique_id.split('.')[1] === packageName &&
        node.depends_on?.nodes?.includes(seedId)
      )
        dependent.add(node.unique_id);
    }
    for (const name of [...old.config.keys()].sort()) {
      if (!current.header.has(name)) {
        uncomparable.push({ seed_id: seedId, column_name: name, reason: 'column-missing' });
        continue;
      }
      const beforeType = old.config.get(name)!;
      const afterType = current.config.get(name);
      if (afterType === undefined)
        changes.push({
          seed_id: seedId,
          column_name: name,
          kind: 'override-removed',
          before_type: beforeType,
          dependent_model_ids: [...dependent].sort(),
          evidenceLevel: 'model_inferred',
        });
      else if (afterType !== beforeType)
        changes.push({
          seed_id: seedId,
          column_name: name,
          kind: 'normalized-type-changed',
          before_type: beforeType,
          after_type: afterType,
          dependent_model_ids: [...dependent].sort(),
          evidenceLevel: 'model_inferred',
        });
    }
  }
  return { changes, uncomparable, evidenceLevel: 'model_inferred' };
}
