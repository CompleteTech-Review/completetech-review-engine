export const DBT_SEED_CLASSIFICATION_FLOW_VERSION = '1.0.0';

const NODE_LIMIT = 5000;
const EXPOSURE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const CLASSIFICATION_LIMIT = 20000;
const ID_LIMIT = 512;
const COLUMN_LIMIT = 512;

export interface DbtSeedFlowNode {
  readonly unique_id: string;
  readonly resource_type: 'seed' | 'model';
  readonly depends_on?: { readonly nodes?: readonly string[] };
}

export interface DbtSeedFlowExposure {
  readonly unique_id: string;
  readonly model_ids: readonly string[];
}

export interface DbtSeedColumnLineageEdge {
  readonly from_model_id: string;
  readonly from_column_name: string;
  readonly to_model_id: string;
  readonly to_column_name: string;
  readonly resolved: boolean;
}

export interface DbtSeedColumnClassification {
  readonly seed_id: string;
  readonly column_name: string;
  readonly classification_id: string;
}

export interface DbtSeedClassificationFlowManifest {
  readonly complete: boolean;
  readonly nodes: readonly DbtSeedFlowNode[];
  readonly exposures: readonly DbtSeedFlowExposure[];
  readonly column_edges: readonly DbtSeedColumnLineageEdge[];
}

export interface DbtSeedClassificationFlowFinding {
  readonly seed_id: string;
  readonly column_name: string;
  readonly exposure_id: string;
  readonly classification_changes: readonly {
    readonly classification_id: string;
    readonly change: 'newly-classified-seed' | 'new-path';
  }[];
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSeedClassificationFlowDiagnostic {
  readonly code: 'incomplete-inventory' | 'incomplete-column-lineage';
  readonly seed_id?: string;
  readonly column_name?: string;
  readonly exposure_id?: string;
}

/** Compares supplied seed-column labels and resolved column paths across retained dbt inventories. */
export function projectDbtSeedClassificationFlow(input: {
  readonly base: DbtSeedClassificationFlowManifest;
  readonly head: DbtSeedClassificationFlowManifest;
  readonly base_classifications: readonly DbtSeedColumnClassification[];
  readonly head_classifications: readonly DbtSeedColumnClassification[];
}): {
  readonly validatorVersion: typeof DBT_SEED_CLASSIFICATION_FLOW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly DbtSeedClassificationFlowFinding[];
  readonly diagnostics: readonly DbtSeedClassificationFlowDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt seed classification flow input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  const columnOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= COLUMN_LIMIT;
  if (
    !input ||
    typeof input !== 'object' ||
    !input.base ||
    !input.head ||
    !Array.isArray(input.base_classifications) ||
    !Array.isArray(input.head_classifications)
  )
    throw invalid();

  const validateManifest = (manifest: DbtSeedClassificationFlowManifest) => {
    if (
      !manifest ||
      typeof manifest !== 'object' ||
      typeof manifest.complete !== 'boolean' ||
      !Array.isArray(manifest.nodes) ||
      manifest.nodes.length > NODE_LIMIT ||
      !Array.isArray(manifest.exposures) ||
      manifest.exposures.length > EXPOSURE_LIMIT ||
      !Array.isArray(manifest.column_edges) ||
      manifest.column_edges.length > EDGE_LIMIT
    )
      throw invalid();
    const nodes = new Map<string, DbtSeedFlowNode>();
    let dependencyCount = 0;
    for (const node of manifest.nodes) {
      if (
        !node ||
        typeof node !== 'object' ||
        Array.isArray(node) ||
        !idOk(node.unique_id) ||
        !['seed', 'model'].includes(node.resource_type) ||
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
          dependencyCount += node.depends_on.nodes.length;
          if (dependencyCount > EDGE_LIMIT) throw invalid();
        }
      }
      nodes.set(node.unique_id, node);
    }
    const exposures = new Map<string, DbtSeedFlowExposure>();
    let exposureLinkCount = 0;
    for (const exposure of manifest.exposures) {
      if (
        !exposure ||
        typeof exposure !== 'object' ||
        Array.isArray(exposure) ||
        !idOk(exposure.unique_id) ||
        exposures.has(exposure.unique_id) ||
        !Array.isArray(exposure.model_ids) ||
        exposure.model_ids.some((id: unknown) => !idOk(id)) ||
        exposure.model_ids.some(
          (id: unknown) => !idOk(id) || nodes.get(id)?.resource_type !== 'model',
        ) ||
        new Set(exposure.model_ids).size !== exposure.model_ids.length
      )
        throw invalid();
      exposureLinkCount += exposure.model_ids.length;
      if (exposureLinkCount > EDGE_LIMIT) throw invalid();
      exposures.set(exposure.unique_id, exposure);
    }
    const edges = new Map<string, DbtSeedColumnLineageEdge[]>();
    for (const edge of manifest.column_edges) {
      if (
        !edge ||
        typeof edge !== 'object' ||
        Array.isArray(edge) ||
        !idOk(edge.from_model_id) ||
        !columnOk(edge.from_column_name) ||
        !idOk(edge.to_model_id) ||
        !columnOk(edge.to_column_name) ||
        typeof edge.resolved !== 'boolean'
      )
        throw invalid();
      if (!edge.resolved) continue;
      const from = nodes.get(edge.from_model_id);
      const to = nodes.get(edge.to_model_id);
      if (
        !from ||
        !to ||
        (from.resource_type !== 'seed' && from.resource_type !== 'model') ||
        to.resource_type !== 'model'
      )
        throw invalid();
      const key = coordinate(edge.from_model_id, edge.from_column_name);
      const list = edges.get(key) ?? [];
      list.push(edge);
      edges.set(key, list);
    }
    for (const list of edges.values())
      list.sort(
        (a, b) =>
          compareId(a.to_model_id, b.to_model_id) || compareId(a.to_column_name, b.to_column_name),
      );
    return { nodes, exposures, edges };
  };
  const base = validateManifest(input.base);
  const head = validateManifest(input.head);
  let classificationCount = 0;
  const validateClassifications = (
    items: readonly DbtSeedColumnClassification[],
    manifest: typeof base,
  ) => {
    const result = new Map<string, Set<string>>();
    for (const item of items) {
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        !idOk(item.seed_id) ||
        !columnOk(item.column_name) ||
        !idOk(item.classification_id) ||
        manifest.nodes.get(item.seed_id)?.resource_type !== 'seed'
      )
        throw invalid();
      if (++classificationCount > CLASSIFICATION_LIMIT) throw invalid();
      const key = coordinate(item.seed_id, item.column_name);
      const ids = result.get(key) ?? new Set<string>();
      ids.add(item.classification_id);
      result.set(key, ids);
    }
    return result;
  };
  const baseLabels = validateClassifications(input.base_classifications, base);
  const headLabels = validateClassifications(input.head_classifications, head);
  const diagnostics: DbtSeedClassificationFlowDiagnostic[] = [];
  if (!input.base.complete) diagnostics.push({ code: 'incomplete-inventory' });
  if (!input.head.complete) diagnostics.push({ code: 'incomplete-inventory' });
  if (!input.base.complete || !input.head.complete)
    return {
      validatorVersion: DBT_SEED_CLASSIFICATION_FLOW_VERSION,
      evidenceLevel: 'model_inferred',
      findings: [],
      diagnostics,
    };

  const findings: DbtSeedClassificationFlowFinding[] = [];
  const diagnosticKeys = new Set<string>();
  const retainedSeedIds = [...head.nodes]
    .filter(
      ([id, node]) => node.resource_type === 'seed' && base.nodes.get(id)?.resource_type === 'seed',
    )
    .map(([id]) => id)
    .sort(compareId);
  for (const seedId of retainedSeedIds) {
    const columns = [...headLabels.keys()]
      .filter((key) => key.startsWith(`${seedId}\0`))
      .map((key) => key.slice(seedId.length + 1))
      .sort(compareId);
    for (const columnName of columns) {
      const key = coordinate(seedId, columnName);
      const oldIds = baseLabels.get(key) ?? new Set<string>();
      for (const [exposureId, exposure] of [...head.exposures].sort(([a], [b]) =>
        compareId(a, b),
      )) {
        const witness = shortestWitness(head, seedId, columnName, exposure.model_ids, exposureId);
        if (!witness) {
          const maybeReachable = hasModelRoute(head, seedId, exposure.model_ids);
          if (maybeReachable) {
            const diagnosticKey = `${seedId}\0${columnName}\0${exposureId}`;
            if (!diagnosticKeys.has(diagnosticKey)) {
              diagnosticKeys.add(diagnosticKey);
              diagnostics.push({
                code: 'incomplete-column-lineage',
                seed_id: seedId,
                column_name: columnName,
                exposure_id: exposureId,
              });
            }
          }
          continue;
        }
        const hadPath =
          base.exposures.has(exposureId) &&
          shortestWitness(
            base,
            seedId,
            columnName,
            base.exposures.get(exposureId)!.model_ids,
            exposureId,
          ) !== undefined;
        const classificationChanges: DbtSeedClassificationFlowFinding['classification_changes'][number][] =
          [];
        for (const classificationId of [...(headLabels.get(key) ?? [])].sort(compareId)) {
          if (!oldIds.has(classificationId))
            classificationChanges.push({
              classification_id: classificationId,
              change: 'newly-classified-seed',
            });
          else if (!hadPath)
            classificationChanges.push({ classification_id: classificationId, change: 'new-path' });
        }
        if (classificationChanges.length) {
          findings.push({
            seed_id: seedId,
            column_name: columnName,
            exposure_id: exposureId,
            classification_changes: classificationChanges,
            witness,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }
  findings.sort(
    (a, b) =>
      compareId(a.seed_id, b.seed_id) ||
      compareId(a.column_name, b.column_name) ||
      compareId(a.exposure_id, b.exposure_id),
  );
  diagnostics.sort(
    (a, b) =>
      compareId(a.seed_id ?? '', b.seed_id ?? '') ||
      compareId(a.column_name ?? '', b.column_name ?? '') ||
      compareId(a.exposure_id ?? '', b.exposure_id ?? '') ||
      compareId(a.code, b.code),
  );
  return {
    validatorVersion: DBT_SEED_CLASSIFICATION_FLOW_VERSION,
    evidenceLevel: 'model_inferred',
    findings,
    diagnostics,
  };
}

interface ValidatedManifest {
  readonly nodes: Map<string, DbtSeedFlowNode>;
  readonly exposures: Map<string, DbtSeedFlowExposure>;
  readonly edges: Map<string, DbtSeedColumnLineageEdge[]>;
}

function shortestWitness(
  manifest: ValidatedManifest,
  seedId: string,
  columnName: string,
  exposureModelIds: readonly string[],
  exposureId: string,
): readonly string[] | undefined {
  const targets = new Set(exposureModelIds);
  const queue: { coordinate: string; path: string[] }[] = [
    { coordinate: coordinate(seedId, columnName), path: [`${seedId}.${columnName}`] },
  ];
  const visited = new Set<string>();
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    if (visited.has(current.coordinate)) continue;
    visited.add(current.coordinate);
    const [modelId] = splitCoordinate(current.coordinate);
    if (targets.has(modelId)) return [...current.path, exposureId];
    for (const edge of manifest.edges.get(current.coordinate) ?? []) {
      const next = coordinate(edge.to_model_id, edge.to_column_name);
      if (!visited.has(next))
        queue.push({
          coordinate: next,
          path: [...current.path, `${edge.to_model_id}.${edge.to_column_name}`],
        });
    }
  }
  return undefined;
}

function hasModelRoute(
  manifest: ValidatedManifest,
  seedId: string,
  exposureModelIds: readonly string[],
): boolean {
  const targets = new Set(exposureModelIds);
  const pending = [seedId];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (targets.has(id)) return true;
    for (const node of manifest.nodes.values())
      if (node.depends_on?.nodes?.includes(id)) pending.push(node.unique_id);
  }
  return false;
}

function coordinate(modelId: string, columnName: string): string {
  return `${modelId}\0${columnName}`;
}
function splitCoordinate(value: string): [string, string] {
  const index = value.indexOf('\0');
  return [value.slice(0, index), value.slice(index + 1)];
}
function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
