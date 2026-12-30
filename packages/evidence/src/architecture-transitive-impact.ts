/** Compares complete caller-normalized graphs; it does not extract imports or verify provenance. */
export const ARCHITECTURE_TRANSITIVE_IMPACT_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ArchitectureDependencyImpact {
  readonly module: string;
  readonly kind: 'direct' | 'indirect';
  readonly chain: readonly string[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalize(input: unknown): Map<string, string[]> {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT) return invalid();
  const graph = new Map<string, string[]>();
  let edgeCount = 0;
  for (const record of input) {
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
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareNames));
  }
  for (const imports of graph.values())
    for (const target of imports) if (!graph.has(target)) return invalid();
  return new Map([...graph].sort(([a], [b]) => compareNames(a, b)));
}

function reverseGraph(graph: Map<string, string[]>): Map<string, string[]> {
  const reverse = new Map([...graph.keys()].map((module) => [module, [] as string[]]));
  for (const [module, imports] of graph)
    for (const target of imports) reverse.get(target)!.push(module);
  for (const callers of reverse.values()) callers.sort(compareNames);
  return reverse;
}

function reachableChains(graph: Map<string, string[]>, target: string): Map<string, string[]> {
  const reverse = reverseGraph(graph);
  const distance = new Map<string, number>([[target, 0]]);
  const queue = [target];
  for (let index = 0; index < queue.length; index++) {
    const module = queue[index]!;
    for (const caller of reverse.get(module)!) {
      if (distance.has(caller)) continue;
      distance.set(caller, distance.get(module)! + 1);
      queue.push(caller);
    }
  }

  const chains = new Map<string, string[]>([[target, [target]]]);
  const byDistance = [...distance.keys()].sort(
    (a, b) => distance.get(a)! - distance.get(b)! || compareNames(a, b),
  );
  for (const module of byDistance) {
    if (module === target) continue;
    const candidates = graph
      .get(module)!
      .filter((next) => distance.get(next) === distance.get(module)! - 1)
      .map((next) => [module, ...chains.get(next)!]);
    candidates.sort((a, b) => {
      for (let index = 0; index < a.length; index++) {
        const order = compareNames(a[index]!, b[index]!);
        if (order) return order;
      }
      return 0;
    });
    chains.set(module, candidates[0]!);
  }
  return chains;
}

/** Finds existing modules that newly reach the selected target in the head graph. */
export function compareArchitectureTransitiveImpact(input: {
  readonly target: string;
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
}): {
  readonly validatorVersion: typeof ARCHITECTURE_TRANSITIVE_IMPACT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly target: string;
  readonly dependencies: readonly ArchitectureDependencyImpact[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !validName(input.target))
    return invalid();
  const base = normalize(input.base);
  const head = normalize(input.head);
  if (!base.has(input.target) || !head.has(input.target)) return invalid();

  const before = reachableChains(base, input.target);
  const after = reachableChains(head, input.target);
  const dependencies: ArchitectureDependencyImpact[] = [];
  for (const [module, chain] of after) {
    if (module === input.target || !base.has(module) || before.has(module)) continue;
    dependencies.push({ module, kind: chain.length === 2 ? 'direct' : 'indirect', chain });
  }
  dependencies.sort((a, b) => compareNames(a.module, b.module));
  return {
    validatorVersion: ARCHITECTURE_TRANSITIVE_IMPACT_VERSION,
    evidenceCeiling: 'static_tool',
    target: input.target,
    dependencies,
  };
}
