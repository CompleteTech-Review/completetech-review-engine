import {
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_LINEAGE_CYCLES_VERSION = '1.0.0';

export interface DbtLineageCycleManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export type DbtLineageCycleStatus = 'new' | 'existing' | 'uncertain';

export interface DbtLineageCycleGroup {
  readonly key: string;
  readonly status: DbtLineageCycleStatus;
  readonly node_ids: readonly string[];
  readonly model_ids: readonly string[];
  readonly dependent_model_ids: readonly string[];
  readonly witness: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtLineageCycleDiagnostic extends DbtLineageDiagnostic {
  readonly side: 'base' | 'head';
}

export interface DbtLineageCycleComparison {
  readonly validatorVersion: typeof DBT_LINEAGE_CYCLES_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly cycles: readonly DbtLineageCycleGroup[];
  readonly newCycles: readonly DbtLineageCycleGroup[];
  readonly newlyCyclicModelIds: readonly string[];
  readonly dependentModelIds: readonly string[];
  readonly diagnostics: readonly DbtLineageCycleDiagnostic[];
}

interface GroupedCycle {
  readonly key: string;
  readonly node_ids: readonly string[];
  readonly dependent_model_ids: Set<string>;
  witness: readonly string[];
}

/** Compare cyclic dependencies across complete normalized manifests without running dbt or parsing SQL. */
export function compareDbtLineageCycles(input: {
  readonly base: DbtLineageCycleManifest;
  readonly head: DbtLineageCycleManifest;
}): DbtLineageCycleComparison {
  const invalid = () => new Error('invalid dbt manifest input');
  if (!input || typeof input !== 'object' || !input.base || !input.head) throw invalid();

  const validEnvelope = (manifest: DbtLineageCycleManifest) =>
    manifest &&
    typeof manifest === 'object' &&
    Array.isArray(manifest.nodes) &&
    Array.isArray(manifest.sources) &&
    manifest.nodes.every((node) => node && typeof node === 'object') &&
    manifest.sources.every((source) => source && typeof source === 'object');
  if (!validEnvelope(input.base) || !validEnvelope(input.head)) throw invalid();

  const project = (manifest: DbtLineageCycleManifest) =>
    projectDbtModelLineage({
      nodes: manifest.nodes,
      sources: manifest.sources,
      changedModelIds: manifest.nodes
        .filter((node) => node.resource_type === 'model')
        .map((node) => node.unique_id),
    });

  const base = project(input.base);
  const head = project(input.head);

  const headModels = new Set(
    input.head.nodes.filter((node) => node.resource_type === 'model').map((node) => node.unique_id),
  );
  const baseGrouped = groupCycles(base.diagnostics);
  const headGrouped = groupCycles(head.diagnostics);

  const baseCyclicModelIds = new Set<string>();
  for (const group of baseGrouped.values()) {
    for (const nodeId of group.node_ids) baseCyclicModelIds.add(nodeId);
  }

  const baseUncertainModels = new Set<string>();
  const diagnostics: DbtLineageCycleDiagnostic[] = [];
  for (const [side, result] of [
    ['base', base],
    ['head', head],
  ] as const) {
    for (const diagnostic of result.diagnostics) {
      if (diagnostic.code === 'cycle') continue;
      if (side === 'base') baseUncertainModels.add(diagnostic.model_id);
      diagnostics.push({ side, ...diagnostic });
    }
  }
  diagnostics.sort(compareDiagnostic);

  const headCyclicModelIds = new Set<string>();
  const allDependentModelIds = new Set<string>();
  const cycles: DbtLineageCycleGroup[] = [];

  for (const group of [...headGrouped.values()].sort((a, b) =>
    comparePath(a.node_ids, b.node_ids),
  )) {
    const modelIds = group.node_ids.filter((id) => headModels.has(id));
    const dependentModelIds = [...group.dependent_model_ids].sort(compareId);
    for (const id of modelIds) headCyclicModelIds.add(id);
    for (const id of dependentModelIds) allDependentModelIds.add(id);

    const priorObserved = baseGrouped.has(group.key);
    const relevantBaseModels = modelIds.length > 0 ? modelIds : dependentModelIds;
    const priorUncertain = relevantBaseModels.some((id) => baseUncertainModels.has(id));

    const status: DbtLineageCycleStatus = priorObserved
      ? 'existing'
      : priorUncertain
        ? 'uncertain'
        : 'new';

    cycles.push({
      key: group.key,
      status,
      node_ids: group.node_ids,
      model_ids: modelIds,
      dependent_model_ids: dependentModelIds,
      witness: group.witness,
      evidenceLevel: 'model_inferred',
    });
  }

  const newCycles = cycles.filter((cycle) => cycle.status === 'new');
  const newlyCyclicModelIds = [
    ...new Set(
      newCycles.flatMap((cycle) => cycle.model_ids.filter((id) => !baseCyclicModelIds.has(id))),
    ),
  ].sort(compareId);
  const dependentModelIds = [...allDependentModelIds]
    .filter((id) => !headCyclicModelIds.has(id))
    .sort(compareId);

  return {
    validatorVersion: DBT_LINEAGE_CYCLES_VERSION,
    evidenceLevel: 'model_inferred',
    cycles,
    newCycles,
    newlyCyclicModelIds,
    dependentModelIds,
    diagnostics,
  };
}

function groupCycles(diagnostics: readonly DbtLineageDiagnostic[]): Map<string, GroupedCycle> {
  const groups = new Map<string, GroupedCycle>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.code !== 'cycle' || !diagnostic.cycle || diagnostic.cycle.length === 0) continue;
    const nodeIds = [...new Set(diagnostic.cycle)].sort(compareId);
    const key = nodeIds.join('|');
    const witness = canonicalizeCyclePath(diagnostic.cycle);
    const existing = groups.get(key);
    if (!existing) {
      const dependentModelIds = new Set<string>();
      if (!nodeIds.includes(diagnostic.model_id)) dependentModelIds.add(diagnostic.model_id);
      groups.set(key, {
        key,
        node_ids: nodeIds,
        dependent_model_ids: dependentModelIds,
        witness,
      });
    } else {
      if (!nodeIds.includes(diagnostic.model_id))
        existing.dependent_model_ids.add(diagnostic.model_id);
      if (comparePath(witness, existing.witness) < 0) existing.witness = witness;
    }
  }
  return groups;
}

function canonicalizeCyclePath(cycle: readonly string[]): readonly string[] {
  if (cycle.length <= 2) return [...cycle];
  const isClosed = cycle[0] === cycle[cycle.length - 1];
  const ring = isClosed ? cycle.slice(0, -1) : [...cycle];
  let best = ring;
  for (let index = 1; index < ring.length; index++) {
    const rotated = [...ring.slice(index), ...ring.slice(0, index)];
    if (comparePath(rotated, best) < 0) best = rotated;
  }
  return isClosed ? [...best, best[0]!] : best;
}

function compareDiagnostic(a: DbtLineageCycleDiagnostic, b: DbtLineageCycleDiagnostic): number {
  return (
    compareId(a.side, b.side) ||
    compareId(a.code, b.code) ||
    compareId(a.model_id, b.model_id) ||
    compareId(a.node_id ?? '', b.node_id ?? '') ||
    comparePath(a.cycle ?? [], b.cycle ?? [])
  );
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const compared = compareId(a[index]!, b[index]!);
    if (compared !== 0) return compared;
  }
  return a.length - b.length;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
