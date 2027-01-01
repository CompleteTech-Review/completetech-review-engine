/** Compares caller-normalized import graphs using a caller-supplied layer assignment. */
export const IMPORT_LAYER_DIRECTION_DRIFT_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}
export interface ImportLayerDirectionSnapshot {
  readonly complete: boolean;
  readonly modules: readonly ImportModule[];
}
export interface ImportModuleLayer {
  readonly module: string;
  readonly layer: string;
}
export interface ImportLayerDirectionFinding {
  readonly status: 'new-reverse-direction' | 'pre-existing-bidirectional';
  readonly fromLayer: string;
  readonly toLayer: string;
  readonly forward: { readonly source: string; readonly target: string };
  readonly reverse: { readonly source: string; readonly target: string };
}

type Graph = Map<string, Set<string>>;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function normalizeGraph(snapshot: ImportLayerDirectionSnapshot): {
  complete: boolean;
  graph: Graph;
} {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.modules) ||
    snapshot.modules.length > MODULE_LIMIT
  )
    invalid();
  const graph: Graph = new Map();
  let edgeCount = 0;
  for (const record of snapshot.modules) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validName(record.module) ||
      !Array.isArray(record.imports) ||
      graph.has(record.module)
    )
      invalid();
    edgeCount += record.imports.length;
    if (edgeCount > EDGE_LIMIT) invalid();
    const targets = new Set<string>();
    for (const target of record.imports) {
      if (!validName(target)) invalid();
      targets.add(target);
    }
    graph.set(record.module, targets);
  }
  for (const targets of graph.values())
    for (const target of targets) if (!graph.has(target)) invalid();
  return { complete: snapshot.complete, graph };
}

export function compareImportLayerDirectionDrift(input: {
  readonly base: ImportLayerDirectionSnapshot;
  readonly head: ImportLayerDirectionSnapshot;
  readonly ownership: {
    readonly complete: boolean;
    readonly modules: readonly ImportModuleLayer[];
  };
}): {
  readonly validatorVersion: typeof IMPORT_LAYER_DIRECTION_DRIFT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'incomplete';
  readonly findings: readonly ImportLayerDirectionFinding[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !input.ownership ||
    typeof input.ownership !== 'object' ||
    Array.isArray(input.ownership) ||
    typeof input.ownership.complete !== 'boolean' ||
    !Array.isArray(input.ownership.modules) ||
    input.ownership.modules.length > MODULE_LIMIT
  )
    invalid();
  const base = normalizeGraph(input.base);
  const head = normalizeGraph(input.head);
  const layers = new Map<string, string>();
  for (const entry of input.ownership.modules) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validName(entry.module) ||
      !validName(entry.layer) ||
      layers.has(entry.module)
    )
      invalid();
    layers.set(entry.module, entry.layer);
  }
  const empty = {
    validatorVersion: IMPORT_LAYER_DIRECTION_DRIFT_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status: 'incomplete' as const,
    findings: [] as const,
  } as const;
  if (!base.complete || !head.complete || !input.ownership.complete) return empty;
  const baseNames = [...base.graph.keys()].sort(compareText);
  const headNames = [...head.graph.keys()].sort(compareText);
  if (
    baseNames.length !== headNames.length ||
    baseNames.some((name, index) => name !== headNames[index])
  )
    invalid();
  if (layers.size !== head.graph.size || headNames.some((name) => !layers.has(name))) invalid();

  const directionEdges = (graph: Graph, from: string, to: string) => {
    const edges: { source: string; target: string }[] = [];
    for (const source of [...graph.keys()].sort(compareText)) {
      if (layers.get(source) !== from) continue;
      for (const target of [...graph.get(source)!].sort(compareText))
        if (layers.get(target) === to) edges.push({ source, target });
    }
    return edges;
  };
  const pairs = new Set<string>();
  for (const [source, targets] of head.graph)
    for (const target of targets) {
      const from = layers.get(source)!;
      const to = layers.get(target)!;
      if (from !== to) {
        const [first, second] = compareText(from, to) < 0 ? [from, to] : [to, from];
        pairs.add(`${first}\0${second}`);
      }
    }
  const findings: ImportLayerDirectionFinding[] = [];
  for (const key of pairs) {
    const [from, to] = key.split('\0') as [string, string];
    const forwardHead = directionEdges(head.graph, from, to);
    const reverseHead = directionEdges(head.graph, to, from);
    if (!forwardHead.length || !reverseHead.length) continue;
    const forwardBase = directionEdges(base.graph, from, to);
    const reverseBase = directionEdges(base.graph, to, from);
    if (forwardBase.length && reverseBase.length) {
      findings.push({
        status: 'pre-existing-bidirectional',
        fromLayer: from,
        toLayer: to,
        forward: forwardHead[0]!,
        reverse: reverseHead[0]!,
      });
    } else if (forwardBase.length) {
      findings.push({
        status: 'new-reverse-direction',
        fromLayer: from,
        toLayer: to,
        forward: forwardBase[0]!,
        reverse: reverseHead[0]!,
      });
    } else if (reverseBase.length) {
      findings.push({
        status: 'new-reverse-direction',
        fromLayer: to,
        toLayer: from,
        forward: reverseBase[0]!,
        reverse: forwardHead[0]!,
      });
    }
  }
  findings.sort(
    (a, b) =>
      compareText(a.fromLayer, b.fromLayer) ||
      compareText(a.toLayer, b.toLayer) ||
      compareText(a.status, b.status),
  );
  return {
    validatorVersion: IMPORT_LAYER_DIRECTION_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'complete',
    findings,
  };
}
