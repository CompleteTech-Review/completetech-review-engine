/** Projects caller-decoded dbt manifest dependency references; it does not run dbt or inspect SQL. */
export const DBT_MODEL_LINEAGE_VERSION = '1.0.0';
const NODE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const TRAVERSAL_LIMIT = 10000;

export interface DbtManifestNode {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly depends_on?: { readonly nodes?: readonly string[] };
}
export interface DbtManifestSource {
  readonly unique_id: string;
}
export interface DbtModelSourcePath {
  readonly model_id: string;
  readonly source_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtLineageDiagnostic {
  readonly code: 'unresolved-node' | 'cycle' | 'incomplete-input' | 'traversal-limit';
  readonly model_id: string;
  readonly node_id?: string;
  readonly cycle?: readonly string[];
}

/** Missing depends_on/nodes is unknown; an explicitly empty nodes array is complete. */
export function projectDbtModelLineage(input: {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly changedModelIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_MODEL_LINEAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly paths: readonly DbtModelSourcePath[];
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
    !Array.isArray(input.sources) ||
    !Array.isArray(input.changedModelIds) ||
    input.nodes.length + input.sources.length > NODE_LIMIT ||
    input.changedModelIds.length > NODE_LIMIT
  )
    throw invalid();
  const nodes = new Map<string, DbtManifestNode>();
  const sources = new Set<string>();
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
  for (const s of input.sources) {
    if (
      !s ||
      typeof s !== 'object' ||
      Array.isArray(s) ||
      !idOk(s.unique_id) ||
      sources.has(s.unique_id) ||
      nodes.has(s.unique_id)
    )
      throw invalid();
    sources.add(s.unique_id);
  }
  if (
    new Set(input.changedModelIds).size !== input.changedModelIds.length ||
    input.changedModelIds.some((id) => !idOk(id) || nodes.get(id)?.resource_type !== 'model')
  )
    throw invalid();
  const paths: DbtModelSourcePath[] = [];
  const diagnostics: DbtLineageDiagnostic[] = [];
  for (const modelId of [...input.changedModelIds].sort()) {
    let steps = 0;
    const reportedCycles = new Set<string>();
    const emittedPaths = new Set<string>();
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
          stack.pop();
          continue;
        }
        if (sources.has(frame.id)) {
          const path = [...route, frame.id];
          const key = `${modelId}\u0000${frame.id}\u0000${path.join('\u0000')}`;
          if (!emittedPaths.has(key)) {
            emittedPaths.add(key);
            paths.push({
              model_id: modelId,
              source_id: frame.id,
              node_ids: path,
              evidenceLevel: 'model_inferred',
            });
          }
          stack.pop();
          continue;
        }
        const cycleAt = active.get(frame.id);
        if (cycleAt !== undefined) {
          const cycle = [...route.slice(cycleAt), frame.id];
          const key = [...new Set(cycle)].sort().join('|');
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
        if (node.depends_on?.nodes === undefined) {
          diagnostics.push({ code: 'incomplete-input', model_id: modelId, node_id: frame.id });
          stack.pop();
          continue;
        }
        active.set(frame.id, route.length);
        route.push(frame.id);
        frame.children = node.depends_on.nodes;
      } else if (frame.nextChild < frame.children.length) {
        stack.push({ id: frame.children[frame.nextChild++]!, nextChild: 0 });
      } else {
        active.delete(frame.id);
        route.pop();
        stack.pop();
      }
    }
  }
  const uniqueDiagnostics = new Map<string, DbtLineageDiagnostic>();
  for (const d of diagnostics) uniqueDiagnostics.set(JSON.stringify(d), d);
  return {
    validatorVersion: DBT_MODEL_LINEAGE_VERSION,
    evidenceLevel: 'model_inferred',
    paths,
    diagnostics: [...uniqueDiagnostics.values()],
  };
}
