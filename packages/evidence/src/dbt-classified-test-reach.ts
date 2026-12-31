import {
  projectDbtModelLineage,
  type DbtManifestNode,
  type DbtManifestSource,
} from './dbt-model-lineage.js';

/** Compares direct and indirect test reachability for explicitly classified dbt models. */
export const DBT_CLASSIFIED_TEST_REACH_VERSION = '1.0.0';
const NODE_LIMIT = 5000;
const WORK_LIMIT = 100_000;

export interface DbtClassifiedTestReachSnapshot {
  readonly inventoryComplete: boolean;
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtClassifiedTestReachLoss {
  readonly classified_model_id: string;
  readonly test_id: string;
  readonly previous_kind: 'direct' | 'indirect';
  /** Ordered from classified model through downstream models to the retained test. */
  readonly previous_dependency_path: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtClassifiedTestReachDiagnostic {
  readonly side: 'before' | 'after';
  readonly code:
    'incomplete-inventory' | 'incomplete-input' | 'unresolved-node' | 'traversal-limit';
  readonly node_id?: string;
}

export interface DbtClassifiedTestReachReport {
  readonly validatorVersion: typeof DBT_CLASSIFIED_TEST_REACH_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly losses: readonly DbtClassifiedTestReachLoss[];
  readonly diagnostics: readonly DbtClassifiedTestReachDiagnostic[];
}

interface Relation {
  readonly kind: 'direct' | 'indirect';
  readonly path: readonly string[];
}

interface ReachGraph {
  readonly byId: ReadonlyMap<string, DbtManifestNode>;
  readonly downstream: ReadonlyMap<string, readonly string[]>;
  readonly tests: readonly DbtManifestNode[];
}

function invalid(): never {
  throw new Error('invalid dbt classified test reach input');
}

function idOk(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function compareId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePath(left: readonly string[], right: readonly string[]): number {
  if (left.length !== right.length) return left.length - right.length;
  for (let index = 0; index < left.length; index++) {
    const compared = compareId(left[index]!, right[index]!);
    if (compared !== 0) return compared;
  }
  return 0;
}

function snapshotDiagnostics(
  side: 'before' | 'after',
  snapshot: DbtClassifiedTestReachSnapshot,
): DbtClassifiedTestReachDiagnostic[] {
  const nodes = new Map(snapshot.nodes.map((node) => [node.unique_id, node]));
  const sources = new Set(snapshot.sources.map((source) => source.unique_id));
  const diagnostics: DbtClassifiedTestReachDiagnostic[] = [];
  if (!snapshot.inventoryComplete) diagnostics.push({ side, code: 'incomplete-inventory' });
  for (const node of snapshot.nodes) {
    if (node.depends_on?.nodes === undefined) {
      diagnostics.push({ side, code: 'incomplete-input', node_id: node.unique_id });
      continue;
    }
    for (const dependency of node.depends_on.nodes) {
      if (!nodes.has(dependency) && !sources.has(dependency))
        diagnostics.push({ side, code: 'unresolved-node', node_id: dependency });
    }
  }
  return diagnostics;
}

function buildReachGraph(nodes: readonly DbtManifestNode[]): ReachGraph {
  const byId = new Map(nodes.map((node) => [node.unique_id, node]));
  const downstream = new Map<string, string[]>();
  const tests = nodes
    .filter((node) => node.resource_type === 'test')
    .sort((a, b) => compareId(a.unique_id, b.unique_id));
  for (const node of nodes) {
    if (node.resource_type !== 'model' || !node.depends_on?.nodes) continue;
    for (const dependency of node.depends_on.nodes) {
      if (byId.get(dependency)?.resource_type !== 'model') continue;
      const consumers = downstream.get(dependency) ?? [];
      consumers.push(node.unique_id);
      downstream.set(dependency, consumers);
    }
  }
  for (const consumers of downstream.values()) consumers.sort(compareId);
  return { byId, downstream, tests };
}

function relationsForClassifiedModel(
  classifiedId: string,
  graph: ReachGraph,
  work: { steps: number },
): Map<string, Relation> | undefined {
  const parent = new Map<string, string | undefined>([[classifiedId, undefined]]);
  const queue = [classifiedId];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    const consumers = graph.downstream.get(current) ?? [];
    work.steps += 1 + consumers.length;
    if (work.steps > WORK_LIMIT) return undefined;
    for (const consumer of consumers) {
      if (parent.has(consumer)) continue;
      parent.set(consumer, current);
      queue.push(consumer);
    }
  }

  const pathTo = (id: string): string[] | undefined => {
    const path: string[] = [];
    let cursor: string | undefined = id;
    while (cursor !== undefined) {
      path.push(cursor);
      cursor = parent.get(cursor);
    }
    work.steps += path.length;
    if (work.steps > WORK_LIMIT) return undefined;
    return path.reverse();
  };
  const result = new Map<string, Relation>();
  for (const test of graph.tests) {
    const dependencies = test.depends_on?.nodes ?? [];
    work.steps += dependencies.length + 1;
    if (work.steps > WORK_LIMIT) return undefined;
    if (dependencies.includes(classifiedId)) {
      result.set(test.unique_id, { kind: 'direct', path: [classifiedId, test.unique_id] });
      continue;
    }
    let best: readonly string[] | undefined;
    for (const dependency of dependencies) {
      if (graph.byId.get(dependency)?.resource_type !== 'model' || !parent.has(dependency))
        continue;
      const dependencyPath = pathTo(dependency);
      if (!dependencyPath) return undefined;
      const candidate = [...dependencyPath, test.unique_id];
      if (!best || comparePath(candidate, best) < 0) best = candidate;
    }
    if (best) result.set(test.unique_id, { kind: 'indirect', path: best });
  }
  return result;
}

/**
 * Compares model-to-test reachability without enumerating dependency paths. The
 * existing lineage projector validates both normalized manifests; bounded breadth
 * first walks then keep one representative path per reachable model and test.
 */
export function compareDbtClassifiedTestReach(input: {
  readonly before: DbtClassifiedTestReachSnapshot;
  readonly after: DbtClassifiedTestReachSnapshot;
  readonly classifiedModelIds: readonly string[];
}): DbtClassifiedTestReachReport {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.classifiedModelIds) ||
    input.classifiedModelIds.length > NODE_LIMIT ||
    input.classifiedModelIds.some((id) => !idOk(id)) ||
    new Set(input.classifiedModelIds).size !== input.classifiedModelIds.length
  )
    invalid();

  for (const snapshot of [input.before, input.after]) {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      typeof snapshot.inventoryComplete !== 'boolean' ||
      !Array.isArray(snapshot.nodes) ||
      !Array.isArray(snapshot.sources)
    )
      invalid();
    // Keep the shared projection as the authority for normalized manifest validation and bounds.
    projectDbtModelLineage({
      nodes: snapshot.nodes,
      sources: snapshot.sources,
      changedModelIds: [],
    });
  }

  const beforeNodes = new Map(input.before.nodes.map((node) => [node.unique_id, node]));
  const afterNodes = new Map(input.after.nodes.map((node) => [node.unique_id, node]));
  const beforeGraph = buildReachGraph(input.before.nodes);
  const afterGraph = buildReachGraph(input.after.nodes);
  if (
    input.classifiedModelIds.some(
      (id) =>
        beforeNodes.get(id)?.resource_type !== 'model' &&
        afterNodes.get(id)?.resource_type !== 'model',
    )
  )
    invalid();

  const diagnostics = [
    ...snapshotDiagnostics('before', input.before),
    ...snapshotDiagnostics('after', input.after),
  ];
  const uncertain = diagnostics.length > 0;
  const losses: DbtClassifiedTestReachLoss[] = [];
  if (!uncertain) {
    const work = { steps: 0 };
    for (const classifiedId of [...input.classifiedModelIds].sort(compareId)) {
      if (
        beforeNodes.get(classifiedId)?.resource_type !== 'model' ||
        afterNodes.get(classifiedId)?.resource_type !== 'model'
      )
        continue;
      const before = relationsForClassifiedModel(classifiedId, beforeGraph, work);
      if (!before) {
        diagnostics.push({ side: 'before', code: 'traversal-limit' });
        losses.length = 0;
        break;
      }
      const after = relationsForClassifiedModel(classifiedId, afterGraph, work);
      if (!after) {
        diagnostics.push({ side: 'after', code: 'traversal-limit' });
        losses.length = 0;
        break;
      }
      for (const [testId, previous] of before) {
        if (after.has(testId)) continue;
        if (
          beforeNodes.get(testId)?.resource_type !== 'test' ||
          afterNodes.get(testId)?.resource_type !== 'test'
        )
          continue;
        losses.push({
          classified_model_id: classifiedId,
          test_id: testId,
          previous_kind: previous.kind,
          previous_dependency_path: previous.path,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  diagnostics.sort(
    (left, right) =>
      compareId(left.side, right.side) ||
      compareId(left.code, right.code) ||
      compareId(left.node_id ?? '', right.node_id ?? ''),
  );
  losses.sort(
    (left, right) =>
      compareId(left.classified_model_id, right.classified_model_id) ||
      compareId(left.test_id, right.test_id),
  );
  return {
    validatorVersion: DBT_CLASSIFIED_TEST_REACH_VERSION,
    evidenceLevel: 'model_inferred',
    losses,
    diagnostics,
  };
}
