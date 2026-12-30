import type { DbtManifestNode, DbtManifestSource } from './dbt-model-lineage.js';

export const DBT_EXPOSURE_LINEAGE_LOSS_VERSION = '1.0.0';
const NODE_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const EXPOSURE_LIMIT = 5000;
const TRAVERSAL_LIMIT = 10000;

export interface DbtExposureLineageManifest {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
}

export interface DbtExposureLineageLoss {
  readonly exposure_id: string;
  readonly source_id: string;
  /** One prior route through normalized manifest IDs; it does not describe SQL or data contents. */
  readonly prior_path: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtExposureLineageDiagnostic {
  readonly side: 'before' | 'after';
  readonly code: 'unresolved-node' | 'cycle' | 'incomplete-input' | 'traversal-limit';
  readonly exposure_id: string;
  readonly node_id?: string;
  readonly cycle?: readonly string[];
}

export interface DbtExposureLineageResult {
  readonly exposure_id: string;
  readonly complete: boolean;
  readonly lostSources: readonly DbtExposureLineageLoss[];
  readonly diagnostics: readonly DbtExposureLineageDiagnostic[];
  readonly evidenceLevel: 'model_inferred';
}

/** Compares caller-decoded dbt dependency IDs. It does not run dbt, inspect SQL, or assert data deletion. */
export function projectDbtExposureLineageLoss(input: {
  readonly before: DbtExposureLineageManifest;
  readonly after: DbtExposureLineageManifest;
  readonly exposureIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_EXPOSURE_LINEAGE_LOSS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly exposures: readonly DbtExposureLineageResult[];
} {
  const invalid = () => new Error('invalid dbt exposure lineage loss input');
  const idOk = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..');
  if (!input || typeof input !== 'object' || !input.before || !input.after ||
      !Array.isArray(input.exposureIds) || input.exposureIds.length > EXPOSURE_LIMIT ||
      new Set(input.exposureIds).size !== input.exposureIds.length) throw invalid();

  const normalize = (manifest: DbtExposureLineageManifest) => {
    if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.nodes) ||
        !Array.isArray(manifest.sources) || manifest.nodes.length + manifest.sources.length > NODE_LIMIT) throw invalid();
    const nodes = new Map<string, DbtManifestNode>();
    const sources = new Set<string>();
    let edges = 0;
    for (const node of manifest.nodes) {
      if (!node || typeof node !== 'object' || Array.isArray(node) || !idOk(node.unique_id) ||
          typeof node.resource_type !== 'string' || !node.resource_type || nodes.has(node.unique_id)) throw invalid();
      if (node.depends_on !== undefined) {
        if (!node.depends_on || typeof node.depends_on !== 'object' || Array.isArray(node.depends_on)) throw invalid();
        if (node.depends_on.nodes !== undefined) {
          if (!Array.isArray(node.depends_on.nodes) || node.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
              new Set(node.depends_on.nodes).size !== node.depends_on.nodes.length) throw invalid();
          edges += node.depends_on.nodes.length;
        }
      }
      if (edges > EDGE_LIMIT) throw invalid();
      nodes.set(node.unique_id, node);
    }
    for (const source of manifest.sources) {
      if (!source || typeof source !== 'object' || Array.isArray(source) || !idOk(source.unique_id) ||
          sources.has(source.unique_id) || nodes.has(source.unique_id)) throw invalid();
      sources.add(source.unique_id);
    }
    return { nodes, sources };
  };
  if (input.exposureIds.some((id) => !idOk(id))) throw invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const walk = (side: 'before' | 'after', exposureId: string, graph: ReturnType<typeof normalize>) => {
    const found = new Map<string, readonly string[]>();
    const diagnostics: DbtExposureLineageDiagnostic[] = [];
    const exposureNode = graph.nodes.get(exposureId);
    if (!exposureNode || exposureNode.resource_type !== 'exposure') {
      diagnostics.push({ side, code: 'unresolved-node', exposure_id: exposureId, node_id: exposureId });
      return { found, diagnostics };
    }
    let steps = 0;
    const active = new Map<string, number>();
    const route: string[] = [];
    const stack: { id: string; children?: readonly string[]; next: number }[] = [{ id: exposureId, next: 0 }];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.children === undefined) {
        if (++steps > TRAVERSAL_LIMIT) {
          diagnostics.push({ side, code: 'traversal-limit', exposure_id: exposureId });
          break;
        }
        if (graph.sources.has(frame.id)) {
          found.set(frame.id, [...route, frame.id]);
          stack.pop();
          continue;
        }
        const cycleAt = active.get(frame.id);
        if (cycleAt !== undefined) {
          diagnostics.push({ side, code: 'cycle', exposure_id: exposureId, cycle: [...route.slice(cycleAt), frame.id] });
          stack.pop();
          continue;
        }
        const node = graph.nodes.get(frame.id);
        if (!node) {
          diagnostics.push({ side, code: 'unresolved-node', exposure_id: exposureId, node_id: frame.id });
          stack.pop();
          continue;
        }
        if (node.depends_on?.nodes === undefined) {
          diagnostics.push({ side, code: 'incomplete-input', exposure_id: exposureId, node_id: frame.id });
          stack.pop();
          continue;
        }
        active.set(frame.id, route.length);
        route.push(frame.id);
        frame.children = node.depends_on.nodes;
      } else if (frame.next < frame.children.length) {
        stack.push({ id: frame.children[frame.next++]!, next: 0 });
      } else {
        active.delete(frame.id);
        route.pop();
        stack.pop();
      }
    }
    return { found, diagnostics };
  };

  const exposures = [...input.exposureIds].sort().map((exposureId): DbtExposureLineageResult => {
    const prior = walk('before', exposureId, before);
    const current = walk('after', exposureId, after);
    const diagnostics = [...prior.diagnostics, ...current.diagnostics];
    const complete = diagnostics.length === 0;
    const lostSources = complete
      ? [...prior.found].filter(([sourceId]) => !current.found.has(sourceId))
          .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
          .map(([source_id, prior_path]) => ({ exposure_id: exposureId, source_id, prior_path, evidenceLevel: 'model_inferred' as const }))
      : [];
    return { exposure_id: exposureId, complete, lostSources, diagnostics, evidenceLevel: 'model_inferred' };
  });
  return { validatorVersion: DBT_EXPOSURE_LINEAGE_LOSS_VERSION, evidenceLevel: 'model_inferred', exposures };
}
