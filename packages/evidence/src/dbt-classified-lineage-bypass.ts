import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

export const DBT_CLASSIFIED_LINEAGE_BYPASS_VERSION = '1.0.0';
const REQUIREMENT_LIMIT = 10000;
const CLASSIFICATION_LIMIT = 5000;
const ID_LIMIT = 512;

export interface DbtClassifiedLineageManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtLineageBypassRequirement {
  readonly modelId: string;
  readonly sourceId: string;
  /** Any one of these caller-designated nodes is an acceptable intermediate. */
  readonly acceptableIntermediateNodeIds: readonly string[];
}

export interface DbtLineageSourceClassification {
  readonly sourceId: string;
  readonly classificationIds: readonly string[];
  readonly complete: boolean;
}

export interface DbtClassifiedLineageBypass {
  readonly modelId: string;
  readonly sourceId: string;
  readonly nodeIds: readonly string[];
  readonly acceptableIntermediateNodeIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtClassifiedLineageBypassDiagnostic {
  readonly modelId: string;
  readonly sourceId: string;
  readonly code: 'incomplete-lineage' | 'incomplete-classification';
  readonly side?: 'before' | 'head';
}

/** Finds new routes that omit every caller-designated acceptable intermediate node. */
export function projectDbtClassifiedLineageBypass(input: {
  readonly before: DbtClassifiedLineageManifest;
  readonly head: DbtClassifiedLineageManifest;
  readonly requirements: readonly DbtLineageBypassRequirement[];
  readonly classifications: readonly DbtLineageSourceClassification[];
}): {
  readonly validatorVersion: typeof DBT_CLASSIFIED_LINEAGE_BYPASS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly bypasses: readonly DbtClassifiedLineageBypass[];
  readonly diagnostics: readonly DbtClassifiedLineageBypassDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt classified lineage bypass input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  if (
    !input ||
    typeof input !== 'object' ||
    !input.before ||
    !input.head ||
    !Array.isArray(input.requirements) ||
    input.requirements.length > REQUIREMENT_LIMIT ||
    !Array.isArray(input.classifications) ||
    input.classifications.length > CLASSIFICATION_LIMIT
  )
    throw invalid();

  const requirements = new Map<string, DbtLineageBypassRequirement>();
  for (const requirement of input.requirements) {
    if (
      !requirement ||
      typeof requirement !== 'object' ||
      Array.isArray(requirement) ||
      !idOk(requirement.modelId) ||
      !idOk(requirement.sourceId) ||
      !Array.isArray(requirement.acceptableIntermediateNodeIds) ||
      requirement.acceptableIntermediateNodeIds.length === 0 ||
      requirement.acceptableIntermediateNodeIds.some((id: unknown) => !idOk(id)) ||
      new Set(requirement.acceptableIntermediateNodeIds).size !==
        requirement.acceptableIntermediateNodeIds.length
    )
      throw invalid();
    const key = `${requirement.modelId}\u0000${requirement.sourceId}`;
    if (requirements.has(key)) throw invalid();
    requirements.set(key, requirement);
  }

  const classifications = new Map<string, DbtLineageSourceClassification>();
  let classificationIdCount = 0;
  for (const classification of input.classifications) {
    if (
      !classification ||
      typeof classification !== 'object' ||
      Array.isArray(classification) ||
      !idOk(classification.sourceId) ||
      typeof classification.complete !== 'boolean' ||
      !Array.isArray(classification.classificationIds) ||
      classifications.has(classification.sourceId)
    )
      throw invalid();
    for (const id of classification.classificationIds) {
      if (!idOk(id) || ++classificationIdCount > REQUIREMENT_LIMIT) throw invalid();
    }
    classifications.set(classification.sourceId, classification);
  }

  const modelIds = [
    ...new Set([...requirements.values()].map((requirement) => requirement.modelId)),
  ].sort(compareId);
  const before = projectDbtModelLineage({
    nodes: input.before.nodes,
    sources: input.before.sources,
    changedModelIds: modelIds,
  });
  const head = projectDbtModelLineage({
    nodes: input.head.nodes,
    sources: input.head.sources,
    changedModelIds: modelIds,
  });
  const diagnostics: DbtClassifiedLineageBypassDiagnostic[] = [];
  const bypasses: DbtClassifiedLineageBypass[] = [];
  const beforeSources = sourceSets(before.paths);
  const headSources = sourceSets(head.paths);
  const beforeNodes = new Map(input.before.nodes.map((node) => [node.unique_id, node]));
  const headNodes = new Map(input.head.nodes.map((node) => [node.unique_id, node]));
  const lineageCodes = new Set(['unresolved-node', 'cycle', 'incomplete-input', 'traversal-limit']);

  for (const [, requirement] of [...requirements].sort(([a], [b]) => compareId(a, b))) {
    const classification = classifications.get(requirement.sourceId);
    if (!classification?.complete || classification.classificationIds.length === 0) {
      diagnostics.push({
        modelId: requirement.modelId,
        sourceId: requirement.sourceId,
        code: 'incomplete-classification',
      });
      continue;
    }
    const beforeIssue = before.diagnostics.find(
      (item) => item.model_id === requirement.modelId && lineageCodes.has(item.code),
    );
    const headIssue = head.diagnostics.find(
      (item) => item.model_id === requirement.modelId && lineageCodes.has(item.code),
    );
    if (beforeIssue || headIssue) {
      if (beforeIssue)
        diagnostics.push({
          modelId: requirement.modelId,
          sourceId: requirement.sourceId,
          code: 'incomplete-lineage',
          side: 'before',
        });
      if (headIssue)
        diagnostics.push({
          modelId: requirement.modelId,
          sourceId: requirement.sourceId,
          code: 'incomplete-lineage',
          side: 'head',
        });
      continue;
    }
    const priorSourceSet = beforeSources.get(requirement.modelId) ?? new Set<string>();
    const headSourceSet = headSources.get(requirement.modelId) ?? new Set<string>();
    if (
      !priorSourceSet.has(requirement.sourceId) ||
      !headSourceSet.has(requirement.sourceId) ||
      !sameSet(priorSourceSet, headSourceSet)
    )
      continue;

    const excluded = new Set(requirement.acceptableIntermediateNodeIds);
    const oldBypass = shortestPath(
      beforeNodes,
      requirement.modelId,
      requirement.sourceId,
      excluded,
    );
    const newBypass = shortestPath(headNodes, requirement.modelId, requirement.sourceId, excluded);
    if (!oldBypass && newBypass) {
      bypasses.push({
        modelId: requirement.modelId,
        sourceId: requirement.sourceId,
        nodeIds: newBypass,
        acceptableIntermediateNodeIds: [...requirement.acceptableIntermediateNodeIds].sort(
          compareId,
        ),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: DBT_CLASSIFIED_LINEAGE_BYPASS_VERSION,
    evidenceLevel: 'model_inferred',
    bypasses,
    diagnostics,
  };
}

function sourceSets(
  paths: readonly { readonly model_id: string; readonly source_id: string }[],
): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const path of paths) {
    const set = result.get(path.model_id) ?? new Set<string>();
    set.add(path.source_id);
    result.set(path.model_id, set);
  }
  return result;
}

function shortestPath(
  nodes: ReadonlyMap<string, DbtManifestNode>,
  start: string,
  target: string,
  excluded: ReadonlySet<string>,
): readonly string[] | undefined {
  const queue: string[][] = [[start]];
  const visited = new Set([start]);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const path = queue[cursor]!;
    const current = path[path.length - 1]!;
    if (current === target) return path;
    const children = [...(nodes.get(current)?.depends_on?.nodes ?? [])].sort(compareId);
    for (const child of children) {
      if (excluded.has(child) || visited.has(child)) continue;
      visited.add(child);
      queue.push([...path, child]);
    }
  }
  return undefined;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((value) => b.has(value));
}
