/** Compares complete caller-normalized import graphs without executing repository code. */
export const ENTRYPOINT_SPECIFIC_IMPORT_LOSS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;
const PER_ENTRY_NODE_VISIT_LIMIT = 100_000;
const LOSS_PAIR_LIMIT = 100_000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface EntrypointSpecificImportLossInput {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
  readonly entrypoints: readonly string[];
}

export interface RemovedImportEdge {
  readonly source: string;
  readonly target: string;
}

export interface EntrypointImportLoss {
  readonly entrypoint: string;
  readonly module: string;
  readonly previousWitness: readonly string[];
  readonly firstRemovedEdge: RemovedImportEdge;
}

export interface EntrypointSpecificImportLossResult {
  readonly validatorVersion: typeof ENTRYPOINT_SPECIFIC_IMPORT_LOSS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly losses: readonly EntrypointImportLoss[];
}

type Graph = Map<string, string[]>;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeGraph(input: readonly ImportModule[]): Graph {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT)
    throw new Error('invalid normalized input');
  const graph: Graph = new Map();
  let edges = 0;
  for (const record of input) {
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validName(record.module) ||
      !Array.isArray(record.imports) ||
      graph.has(record.module)
    ) {
      throw new Error('invalid normalized input');
    }
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) throw new Error('invalid normalized input');
    for (const target of record.imports)
      if (!validName(target)) throw new Error('invalid normalized input');
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareText));
  }
  for (const targets of graph.values())
    for (const target of targets)
      if (!graph.has(target)) throw new Error('invalid normalized input');
  return new Map([...graph].sort(([a], [b]) => compareText(a, b)));
}

function normalizeEntrypoints(input: readonly string[], base: Graph, head: Graph): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MODULE_LIMIT)
    throw new Error('invalid normalized input');
  for (const entry of input)
    if (!validName(entry) || !base.has(entry) || !head.has(entry))
      throw new Error('invalid normalized input');
  return [...new Set<string>(input as string[])].sort(compareText);
}

function reachableFrom(
  graph: Graph,
  entry: string,
  visitLimit: number,
): Map<string, string | null> {
  if (visitLimit < 1) throw new Error('invalid normalized input');
  const previous = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index]!;
    for (const target of graph.get(node)!) {
      if (!previous.has(target)) {
        if (previous.size >= visitLimit) throw new Error('invalid normalized input');
        previous.set(target, node);
        queue.push(target);
      }
    }
  }
  return previous;
}

function witness(previous: Map<string, string | null>, target: string): string[] {
  const path: string[] = [];
  let current: string | null = target;
  while (current !== null) {
    path.push(current);
    current = previous.get(current) ?? null;
  }
  return path.reverse();
}

export function compareEntrypointSpecificImportLoss(
  input: EntrypointSpecificImportLossInput,
): EntrypointSpecificImportLossResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = normalizeGraph(input.base);
  const head = normalizeGraph(input.head);
  const entrypoints = normalizeEntrypoints(input.entrypoints, base, head);
  const headEdges = new Map([...head].map(([module, targets]) => [module, new Set(targets)]));
  const losses: EntrypointImportLoss[] = [];
  let visitedNodes = 0;

  for (const entrypoint of entrypoints) {
    const previous = reachableFrom(base, entrypoint, PER_ENTRY_NODE_VISIT_LIMIT - visitedNodes);
    visitedNodes += previous.size;
    const current = reachableFrom(head, entrypoint, PER_ENTRY_NODE_VISIT_LIMIT - visitedNodes);
    visitedNodes += current.size;
    for (const module of previous.keys()) {
      if (module === entrypoint || !head.has(module) || current.has(module)) continue;
      if (losses.length >= LOSS_PAIR_LIMIT) throw new Error('invalid normalized input');
      const previousWitness = witness(previous, module);
      let firstRemovedEdge: RemovedImportEdge | undefined;
      for (let index = 0; index < previousWitness.length - 1; index++) {
        const source = previousWitness[index]!;
        const target = previousWitness[index + 1]!;
        if (!headEdges.get(source)?.has(target)) {
          firstRemovedEdge = { source, target };
          break;
        }
      }
      if (!firstRemovedEdge) throw new Error('invalid normalized input');
      losses.push({ entrypoint, module, previousWitness, firstRemovedEdge });
    }
  }

  losses.sort((a, b) => compareText(a.entrypoint, b.entrypoint) || compareText(a.module, b.module));
  return {
    validatorVersion: ENTRYPOINT_SPECIFIC_IMPORT_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    losses,
  };
}
