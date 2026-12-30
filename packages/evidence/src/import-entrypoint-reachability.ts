/**
 * Compares complete caller-normalized direct import inventories against an
 * independently supplied stable entry set to identify retained modules that
 * lost their last static path from any declared entry point. It does not
 * extract imports, infer entry points, execute project code, label
 * disconnected modules as dead code, or verify provenance.
 */
export const IMPORT_ENTRYPOINT_REACHABILITY_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportEntrypointReachabilityInput {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
  readonly entrypoints: readonly string[];
}

export interface RemovedImportEdge {
  readonly source: string;
  readonly target: string;
}

export interface UnreachableModuleDelta {
  readonly module: string;
  readonly previousWitness: readonly string[];
  readonly firstRemovedEdge: RemovedImportEdge;
}

export interface ImportEntrypointReachabilityResult {
  readonly validatorVersion: typeof IMPORT_ENTRYPOINT_REACHABILITY_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly unreachableModules: readonly UnreachableModuleDelta[];
}

type Graph = Map<string, string[]>;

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

function normalizeGraph(input: readonly ImportModule[]): Graph {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT) {
    throw new Error('invalid normalized input');
  }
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
    if (edges > EDGE_LIMIT) {
      throw new Error('invalid normalized input');
    }
    for (const target of record.imports) {
      if (!validName(target)) {
        throw new Error('invalid normalized input');
      }
    }
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareText));
  }
  for (const targets of graph.values()) {
    for (const target of targets) {
      if (!graph.has(target)) {
        throw new Error('invalid normalized input');
      }
    }
  }
  return new Map([...graph].sort(([a], [b]) => compareText(a, b)));
}

function normalizeEntrypoints(input: readonly string[], base: Graph, head: Graph): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MODULE_LIMIT) {
    throw new Error('invalid normalized input');
  }
  for (const entry of input) {
    if (!validName(entry) || !base.has(entry) || !head.has(entry)) {
      throw new Error('invalid normalized input');
    }
  }
  return [...new Set<string>(input as string[])].sort(compareText);
}

function reachablePrevious(
  graph: Graph,
  entrypoints: readonly string[],
): Map<string, string | null> {
  const previous = new Map<string, string | null>();
  const queue: string[] = [];
  for (const entry of entrypoints) {
    previous.set(entry, null);
    queue.push(entry);
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    for (const target of graph.get(node)!) {
      if (!previous.has(target)) {
        previous.set(target, node);
        queue.push(target);
      }
    }
  }
  return previous;
}

function buildWitness(previous: Map<string, string | null>, target: string): string[] {
  const witness: string[] = [];
  let current: string | null = target;
  while (current !== null) {
    witness.push(current);
    current = previous.get(current) ?? null;
  }
  return witness.reverse();
}

function findFirstRemovedEdge(
  witness: readonly string[],
  headEdges: Map<string, Set<string>>,
): RemovedImportEdge {
  for (let i = 0; i < witness.length - 1; i++) {
    const source = witness[i]!;
    const target = witness[i + 1]!;
    if (!headEdges.get(source)?.has(target)) {
      return { source, target };
    }
  }
  throw new Error('invalid normalized input');
}

export function compareImportEntrypointReachability(
  input: ImportEntrypointReachabilityInput,
): ImportEntrypointReachabilityResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  const base = normalizeGraph(input.base);
  const head = normalizeGraph(input.head);
  const entrypoints = normalizeEntrypoints(input.entrypoints, base, head);
  const basePrevious = reachablePrevious(base, entrypoints);
  const headPrevious = reachablePrevious(head, entrypoints);
  const headEdges = new Map<string, Set<string>>();
  for (const [module, targets] of head) {
    headEdges.set(module, new Set(targets));
  }

  const unreachableModules: UnreachableModuleDelta[] = [];
  for (const module of head.keys()) {
    if (!basePrevious.has(module) || headPrevious.has(module)) continue;
    const previousWitness = buildWitness(basePrevious, module);
    const firstRemovedEdge = findFirstRemovedEdge(previousWitness, headEdges);
    unreachableModules.push({ module, previousWitness, firstRemovedEdge });
  }

  return {
    validatorVersion: IMPORT_ENTRYPOINT_REACHABILITY_VERSION,
    evidenceCeiling: 'static_tool',
    unreachableModules,
  };
}
