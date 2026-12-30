/** Projects declared dbt exposure reachability from caller-decoded manifest records. */
export const DBT_DOWNSTREAM_EXPOSURES_VERSION = '1.0.0';
const RECORD_LIMIT = 5000;
const EDGE_LIMIT = 20000;
const TRAVERSAL_LIMIT = 10000;
const RESULT_LIMIT = 2000;

export interface DbtExposureNode {
  readonly unique_id: string;
  readonly depends_on: { readonly nodes: readonly string[] };
}
export interface DbtExposureModel {
  readonly unique_id: string;
  readonly resource_type: string;
  readonly enabled?: boolean;
  readonly depends_on?: { readonly nodes?: readonly string[] };
}
export interface DbtExposureSource {
  readonly unique_id: string;
}
export interface DbtDownstreamExposurePath {
  readonly exposure_id: string;
  readonly source_id: string;
  readonly node_ids: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}
export interface DbtExposureDiagnostic {
  readonly code:
    | 'unresolved-node'
    | 'disabled-node'
    | 'cycle'
    | 'incomplete-input'
    | 'traversal-limit'
    | 'result-limit';
  readonly exposure_id: string;
  readonly node_id?: string;
  readonly cycle?: readonly string[];
}

/** Finds changed source tables reached by declared exposures through supplied model dependencies. */
export function projectDbtDownstreamExposures(input: {
  readonly nodes: readonly DbtExposureModel[];
  readonly sources: readonly DbtExposureSource[];
  readonly exposures: readonly DbtExposureNode[];
  readonly changedSourceIds: readonly string[];
}): {
  readonly validatorVersion: typeof DBT_DOWNSTREAM_EXPOSURES_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly paths: readonly DbtDownstreamExposurePath[];
  readonly diagnostics: readonly DbtExposureDiagnostic[];
  readonly complete: boolean;
} {
  const invalid = () => new Error('invalid dbt downstream exposure input');
  const idOk = (v: unknown): v is string =>
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(v) &&
    v.split('/').every((p) => p && p !== '.' && p !== '..');
  if (
    !input ||
    !Array.isArray(input.nodes) ||
    !Array.isArray(input.sources) ||
    !Array.isArray(input.exposures) ||
    !Array.isArray(input.changedSourceIds) ||
    input.nodes.length + input.sources.length + input.exposures.length > RECORD_LIMIT ||
    input.changedSourceIds.length > RECORD_LIMIT
  )
    throw invalid();
  const nodes = new Map<string, DbtExposureModel>();
  const sources = new Set<string>();
  const exposures = new Map<string, DbtExposureNode>();
  let edges = 0;
  for (const n of input.nodes) {
    if (
      !n ||
      typeof n !== 'object' ||
      !idOk(n.unique_id) ||
      typeof n.resource_type !== 'string' ||
      !n.resource_type ||
      nodes.has(n.unique_id) ||
      (n.enabled !== undefined && typeof n.enabled !== 'boolean')
    )
      throw invalid();
    if (
      n.depends_on !== undefined &&
      (!n.depends_on ||
        typeof n.depends_on !== 'object' ||
        (n.depends_on.nodes !== undefined &&
          (!Array.isArray(n.depends_on.nodes) ||
            n.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
            new Set(n.depends_on.nodes).size !== n.depends_on.nodes.length)))
    )
      throw invalid();
    edges += n.depends_on?.nodes?.length ?? 0;
    nodes.set(n.unique_id, n);
  }
  for (const s of input.sources) {
    if (
      !s ||
      typeof s !== 'object' ||
      !idOk(s.unique_id) ||
      sources.has(s.unique_id) ||
      nodes.has(s.unique_id)
    )
      throw invalid();
    sources.add(s.unique_id);
  }
  for (const e of input.exposures) {
    if (
      !e ||
      typeof e !== 'object' ||
      !idOk(e.unique_id) ||
      exposures.has(e.unique_id) ||
      !e.depends_on ||
      !Array.isArray(e.depends_on.nodes) ||
      e.depends_on.nodes.some((id: unknown) => !idOk(id)) ||
      new Set(e.depends_on.nodes).size !== e.depends_on.nodes.length ||
      nodes.has(e.unique_id) ||
      sources.has(e.unique_id)
    )
      throw invalid();
    edges += e.depends_on.nodes.length;
    exposures.set(e.unique_id, e);
  }
  if (
    edges > EDGE_LIMIT ||
    new Set(input.changedSourceIds).size !== input.changedSourceIds.length ||
    input.changedSourceIds.some((id) => !idOk(id) || !sources.has(id))
  )
    throw invalid();
  const changed = new Set(input.changedSourceIds);
  const paths: DbtDownstreamExposurePath[] = [];
  const diagnostics: DbtExposureDiagnostic[] = [];
  let capped = false;
  let limitExposureId = '';
  for (const exposure of [...exposures.values()].sort((a, b) =>
    a.unique_id.localeCompare(b.unique_id),
  )) {
    const found = new Map<string, readonly string[]>();
    let steps = 0;
    const active = new Map<string, number>();
    const reportedCycles = new Set<string>();
    const route: string[] = [];
    const stack: { id: string; children?: readonly string[]; next: number }[] = [
      ...exposure.depends_on.nodes,
    ]
      .sort()
      .reverse()
      .map((id) => ({ id, next: 0 }));
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.children === undefined) {
        if (++steps > TRAVERSAL_LIMIT) {
          diagnostics.push({ code: 'traversal-limit', exposure_id: exposure.unique_id });
          stack.pop();
          continue;
        }
        if (sources.has(frame.id)) {
          if (changed.has(frame.id) && !found.has(frame.id))
            found.set(frame.id, [exposure.unique_id, ...route, frame.id]);
          stack.pop();
          continue;
        }
        const cycleAt = active.get(frame.id);
        if (cycleAt !== undefined) {
          const cycle = [...route.slice(cycleAt), frame.id];
          const key = [...new Set(cycle)].sort().join('|');
          if (!reportedCycles.has(key)) {
            reportedCycles.add(key);
            diagnostics.push({ code: 'cycle', exposure_id: exposure.unique_id, cycle });
          }
          stack.pop();
          continue;
        }
        const node = nodes.get(frame.id);
        if (!node) {
          diagnostics.push({
            code: 'unresolved-node',
            exposure_id: exposure.unique_id,
            node_id: frame.id,
          });
          stack.pop();
          continue;
        }
        if (node.enabled === false) {
          diagnostics.push({
            code: 'disabled-node',
            exposure_id: exposure.unique_id,
            node_id: frame.id,
          });
          stack.pop();
          continue;
        }
        if (node.resource_type !== 'model') {
          stack.pop();
          continue;
        }
        if (node.depends_on?.nodes === undefined) {
          diagnostics.push({
            code: 'incomplete-input',
            exposure_id: exposure.unique_id,
            node_id: frame.id,
          });
          stack.pop();
          continue;
        }
        active.set(frame.id, route.length);
        route.push(frame.id);
        frame.children = [...node.depends_on.nodes].sort();
      } else if (frame.next < frame.children.length)
        stack.push({ id: frame.children[frame.next++]!, next: 0 });
      else {
        active.delete(frame.id);
        route.pop();
        stack.pop();
      }
    }
    for (const sourceId of [...found.keys()].sort()) {
      if (paths.length >= RESULT_LIMIT) {
        capped = true;
        limitExposureId = exposure.unique_id;
        break;
      }
      paths.push({
        exposure_id: exposure.unique_id,
        source_id: sourceId,
        node_ids: found.get(sourceId)!,
        evidenceLevel: 'model_inferred',
      });
    }
    if (capped) break;
  }
  if (capped) diagnostics.push({ code: 'result-limit', exposure_id: limitExposureId });
  const unique = new Map<string, DbtExposureDiagnostic>();
  for (const d of diagnostics) unique.set(JSON.stringify(d), d);
  const resultDiagnostics = [...unique.values()];
  return {
    validatorVersion: DBT_DOWNSTREAM_EXPOSURES_VERSION,
    evidenceLevel: 'model_inferred',
    paths,
    diagnostics: resultDiagnostics,
    complete: resultDiagnostics.length === 0,
  };
}
