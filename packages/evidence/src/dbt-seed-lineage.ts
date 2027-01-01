import type { DbtLineageDiagnostic, DbtManifestNode } from './dbt-model-lineage.js';

/** Projects caller-decoded dbt manifest dependency references to seeds; it does not run dbt or inspect SQL or seed data. */
export const DBT_SEED_LINEAGE_VERSION = '1.0.0';
const NODE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const TRAVERSAL_LIMIT = 10000;

export interface DbtModelSeedPath {
  readonly model_id: string;
  readonly seed_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

/**
 * Traverses depends_on.nodes from explicitly changed models to seed nodes identified by
 * resource_type === 'seed' and unique_id. Missing depends_on/nodes is unknown; an explicitly
 * empty nodes array is complete.
 */
export function projectDbtSeedLineage(input: {
  readonly nodes: readonly DbtManifestNode[];
  readonly changedModelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_SEED_LINEAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly paths: readonly DbtModelSeedPath[];
  readonly diagnostics: readonly DbtLineageDiagnostic[];
} {
  const invalid = () => new Error('invalid dbt manifest input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
    v.split('/').every((p) => p && p !== '.' && p !== '..');

  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.changedModelIds) ||
    input.nodes.length > NODE_LIMIT ||
    input.changedModelIds.length > NODE_LIMIT
  )
    throw invalid();

  const nodes = new Map<string, DbtManifestNode>();
  let edges = 0;
  for (const n of input.nodes) {
    if (
      !n ||
      typeof n !== 'object' ||
      Array.isArray(n) ||
      !idOk(n.unique_id) ||
      typeof n.resource_type !== 'string' ||
      !n.resource_type ||
      nodes.has(n.unique_id)
    )
      throw invalid();
    if (n.depends_on !== undefined) {
      if (!n.depends_on || typeof n.depends_on !== 'object' || Array.isArray(n.depends_on))
        throw invalid();
      if (n.depends_on.nodes !== undefined) {
        if (
          !Array.isArray(n.depends_on.nodes) ||
          n.depends_on.nodes.some((x: unknown) => !idOk(x)) ||
          new Set(n.depends_on.nodes).size !== n.depends_on.nodes.length
        )
          throw invalid();
        edges += n.depends_on.nodes.length;
      }
    }
    if (edges > EDGE_LIMIT) throw invalid();
    nodes.set(n.unique_id, n);
  }

  if (
    new Set(input.changedModelIds).size !== input.changedModelIds.length ||
    input.changedModelIds.some((id) => !idOk(id) || nodes.get(id)?.resource_type !== 'model')
  )
    throw invalid();

  const bestPaths = new Map<string, DbtModelSeedPath>();
  const diagnostics: DbtLineageDiagnostic[] = [];
  let steps = 0;

  for (const modelId of [...input.changedModelIds].sort(compareId)) {
    const reportedCycles = new Set<string>();
    const active = new Map<string, number>();
    const route: string[] = [];
    const stack: { id: string; children?: readonly string[]; nextChild: number }[] = [
      { id: modelId, nextChild: 0 },
    ];

    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.children === undefined) {
        if (++steps > TRAVERSAL_LIMIT) {
          diagnostics.push({ code: 'traversal-limit', model_id: modelId });
          break;
        }
        const cycleAt = active.get(frame.id);
        if (cycleAt !== undefined) {
          const cycle = [...route.slice(cycleAt), frame.id];
          const key = [...new Set(cycle)].sort(compareId).join('|');
          if (!reportedCycles.has(key)) {
            reportedCycles.add(key);
            diagnostics.push({ code: 'cycle', model_id: modelId, cycle });
          }
          stack.pop();
          continue;
        }
        const node = nodes.get(frame.id);
        if (!node) {
          diagnostics.push({ code: 'unresolved-node', model_id: modelId, node_id: frame.id });
          stack.pop();
          continue;
        }
        if (node.resource_type === 'seed') {
          const path = [...route, frame.id];
          const key = `${modelId}\u0000${frame.id}`;
          const existing = bestPaths.get(key);
          if (!existing || comparePath(path, existing.node_ids) < 0) {
            bestPaths.set(key, {
              model_id: modelId,
              seed_id: frame.id,
              node_ids: path,
              evidenceLevel: 'model_inferred',
            });
          }
          stack.pop();
          continue;
        }
        if (node.depends_on?.nodes === undefined) {
          diagnostics.push({ code: 'incomplete-input', model_id: modelId, node_id: frame.id });
          stack.pop();
          continue;
        }
        active.set(frame.id, route.length);
        route.push(frame.id);
        frame.children = [...node.depends_on.nodes].sort(compareId);
      } else if (frame.nextChild < frame.children.length) {
        stack.push({ id: frame.children[frame.nextChild++]!, nextChild: 0 });
      } else {
        active.delete(frame.id);
        route.pop();
        stack.pop();
      }
    }
  }

  const paths = [...bestPaths.values()].sort(
    (a, b) => compareId(a.model_id, b.model_id) || compareId(a.seed_id, b.seed_id),
  );
  const uniqueDiagnostics = new Map<string, DbtLineageDiagnostic>();
  for (const d of diagnostics) uniqueDiagnostics.set(JSON.stringify(d), d);
  const sortedDiagnostics = [...uniqueDiagnostics.values()].sort(
    (a, b) =>
      compareId(a.code, b.code) ||
      compareId(a.model_id, b.model_id) ||
      compareId(a.node_id ?? '', b.node_id ?? '') ||
      comparePath(a.cycle ?? [], b.cycle ?? []),
  );

  return {
    validatorVersion: DBT_SEED_LINEAGE_VERSION,
    evidenceLevel: 'model_inferred',
    paths,
    diagnostics: sortedDiagnostics,
  };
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
