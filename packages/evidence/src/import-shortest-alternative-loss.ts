/** Compares complete normalized imports for loss of independent entrypoint first hops. */
export const IMPORT_SHORTEST_ALTERNATIVE_LOSS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PAIR_LIMIT = 1000;
const TRAVERSAL_WORK_LIMIT = 2_000_000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportEndpointPair {
  readonly entrypoint: string;
  readonly target: string;
}

export interface ImportShortestAlternativeLossInput {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
  readonly pairs: readonly ImportEndpointPair[];
}

export interface FirstHopWitness {
  readonly firstHop: string;
  readonly path: readonly string[];
}

export interface ImportFirstHopLoss {
  readonly entrypoint: string;
  readonly target: string;
  readonly surviving: readonly FirstHopWitness[];
  readonly lost: readonly FirstHopWitness[];
}

export interface ImportShortestAlternativeLossResult {
  readonly validatorVersion: typeof IMPORT_SHORTEST_ALTERNATIVE_LOSS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly findings: readonly ImportFirstHopLoss[];
}

type Graph = Map<string, string[]>;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalize(input: readonly ImportModule[]): Graph {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT) return invalid();
  const graph: Graph = new Map();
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
    const imports: string[] = [];
    for (const target of record.imports) {
      if (!validName(target)) return invalid();
      imports.push(target);
    }
    graph.set(record.module, [...new Set(imports)].sort(compare));
  }
  for (const targets of graph.values())
    for (const target of targets) if (!graph.has(target)) return invalid();
  return new Map([...graph].sort(([a], [b]) => compare(a, b)));
}

function witness(
  graph: Graph,
  entrypoint: string,
  firstHop: string,
  target: string,
  work: { used: number },
): string[] | undefined {
  if (firstHop === target) return [entrypoint, target];
  const queue = [firstHop];
  const previous = new Map<string, string | null>([[firstHop, null]]);
  for (let index = 0; index < queue.length && !previous.has(target); index++) {
    const node = queue[index]!;
    for (const next of graph.get(node)!) {
      if (++work.used > TRAVERSAL_WORK_LIMIT) return invalid();
      if (next === entrypoint || previous.has(next)) continue;
      previous.set(next, node);
      queue.push(next);
    }
  }
  if (!previous.has(target)) return undefined;
  const path = [target];
  let current = target;
  while (current !== firstHop) {
    current = previous.get(current)!;
    path.push(current);
  }
  path.reverse();
  return [entrypoint, ...path];
}

export function compareImportShortestAlternativeLoss(
  input: ImportShortestAlternativeLossInput,
): ImportShortestAlternativeLossResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const base = normalize(input.base);
  const head = normalize(input.head);
  if (!Array.isArray(input.pairs) || input.pairs.length === 0 || input.pairs.length > PAIR_LIMIT)
    return invalid();
  const pairs: ImportEndpointPair[] = [];
  const seen = new Set<string>();
  for (const pair of input.pairs) {
    if (
      !pair ||
      typeof pair !== 'object' ||
      Array.isArray(pair) ||
      !validName(pair.entrypoint) ||
      !validName(pair.target) ||
      pair.entrypoint === pair.target ||
      !base.has(pair.entrypoint) ||
      !head.has(pair.entrypoint) ||
      !base.has(pair.target) ||
      !head.has(pair.target)
    )
      return invalid();
    const key = `${pair.entrypoint}\0${pair.target}`;
    if (seen.has(key)) return invalid();
    seen.add(key);
    pairs.push({ entrypoint: pair.entrypoint, target: pair.target });
  }
  pairs.sort((a, b) => compare(a.entrypoint, b.entrypoint) || compare(a.target, b.target));
  const work = { used: 0 };
  const findings: ImportFirstHopLoss[] = [];
  for (const { entrypoint, target } of pairs) {
    const previous: FirstHopWitness[] = [];
    const current: FirstHopWitness[] = [];
    for (const firstHop of base.get(entrypoint)!) {
      if (firstHop === entrypoint) continue;
      const path = witness(base, entrypoint, firstHop, target, work);
      if (path) previous.push({ firstHop, path });
    }
    for (const firstHop of head.get(entrypoint)!) {
      if (firstHop === entrypoint) continue;
      const path = witness(head, entrypoint, firstHop, target, work);
      if (path) current.push({ firstHop, path });
    }
    if (previous.length > 1 && current.length === 1) {
      const survivingHops = new Set(current.map(({ firstHop }) => firstHop));
      findings.push({
        entrypoint,
        target,
        surviving: current,
        lost: previous.filter(({ firstHop }) => !survivingHops.has(firstHop)),
      });
    }
  }
  return {
    validatorVersion: IMPORT_SHORTEST_ALTERNATIVE_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    findings,
  };
}
