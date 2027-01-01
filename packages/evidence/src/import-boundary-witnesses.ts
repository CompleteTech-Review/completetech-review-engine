/** Compares caller-normalized complete import graphs; it does not extract imports or verify provenance. */
export const IMPORT_BOUNDARY_WITNESSES_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportBoundaryGraph {
  readonly complete: boolean;
  readonly modules: readonly ImportModule[];
}

export interface ImportBoundaryWitness {
  readonly status: 'new';
  readonly kind: 'direct' | 'indirect';
  readonly origin: string;
  readonly destination: string;
  readonly chain: readonly string[];
}

type Graph = Map<string, string[]>;
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= NAME_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeGraph(input: unknown): { complete: boolean; graph: Graph } {
  const candidate = input as Partial<ImportBoundaryGraph> | null;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    Array.isArray(candidate) ||
    typeof candidate.complete !== 'boolean' ||
    !Array.isArray(candidate.modules) ||
    candidate.modules.length > MODULE_LIMIT
  )
    return invalid();
  const snapshot = candidate as ImportBoundaryGraph;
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
      return invalid();
    edgeCount += record.imports.length;
    if (edgeCount > EDGE_LIMIT) return invalid();
    for (const target of record.imports) if (!validName(target)) return invalid();
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareText));
  }
  if (snapshot.complete)
    for (const imports of graph.values())
      for (const target of imports) if (!graph.has(target)) return invalid();
  return { complete: snapshot.complete, graph };
}

function normalizeSet(input: unknown): string[] {
  if (!Array.isArray(input)) return invalid();
  for (let index = 0; index < input.length; index++)
    if (!Object.hasOwn(input, index) || !validName(input[index])) return invalid();
  if (new Set(input).size !== input.length) return invalid();
  return [...input].sort(compareText);
}

function shortestChains(graph: Graph, origin: string): Map<string, string[]> {
  const chains = new Map<string, string[]>([[origin, [origin]]]);
  const queue = [origin];
  for (let index = 0; index < queue.length; index++) {
    const module = queue[index]!;
    for (const next of graph.get(module) ?? []) {
      if (chains.has(next) || !graph.has(next)) continue;
      chains.set(next, [...chains.get(module)!, next]);
      queue.push(next);
    }
  }
  return chains;
}

export function compareImportBoundaryWitnesses(input: {
  readonly origins: readonly string[];
  readonly destinations: readonly string[];
  readonly base: ImportBoundaryGraph;
  readonly head: ImportBoundaryGraph;
}): {
  readonly validatorVersion: typeof IMPORT_BOUNDARY_WITNESSES_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly violations: readonly ImportBoundaryWitness[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const origins = normalizeSet(input.origins);
  const destinations = normalizeSet(input.destinations);
  const base = normalizeGraph(input.base);
  const head = normalizeGraph(input.head);
  if (!base.complete || !head.complete)
    return {
      validatorVersion: IMPORT_BOUNDARY_WITNESSES_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      violations: [],
    };

  const violations: ImportBoundaryWitness[] = [];
  for (const origin of origins) {
    if (!head.graph.has(origin)) continue;
    const before = base.graph.has(origin) ? shortestChains(base.graph, origin) : new Map();
    const after = shortestChains(head.graph, origin);
    for (const destination of destinations) {
      const chain = after.get(destination);
      if (!chain || before.has(destination)) continue;
      violations.push({
        status: 'new',
        kind: chain.length === 2 ? 'direct' : 'indirect',
        origin,
        destination,
        chain,
      });
    }
  }
  return {
    validatorVersion: IMPORT_BOUNDARY_WITNESSES_VERSION,
    evidenceCeiling: 'static_tool',
    complete: true,
    violations,
  };
}
