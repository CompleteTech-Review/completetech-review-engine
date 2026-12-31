/**
 * Explains when a newly reachable forbidden module can be disconnected from an
 * entry module by removing a single added import edge. It compares complete
 * caller-normalized base and head import graphs with explicit entry and
 * forbidden module sets. It does not extract imports, define architectural
 * policy, propose automatic fixes, execute project code, or verify provenance.
 */
export const IMPORT_BOUNDARY_EDGE_CUTS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;
const WORK_LIMIT = 50_000;
const INVALID_INPUT = 'invalid normalized input';
const WORK_BUDGET_EXCEEDED = 'work budget exceeded';

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportEdge {
  readonly from: string;
  readonly to: string;
}

export interface ImportBoundaryEdgeCutsInput {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
  readonly entryModules: readonly string[];
  readonly forbiddenModules: readonly string[];
}

export interface ImportBoundaryEdgeCutPair {
  readonly entry: string;
  readonly forbidden: string;
  /** Shortest directed path from entry to forbidden in head. */
  readonly witness: readonly string[];
  /** Added edges whose individual removal breaks every path from entry to forbidden in head. */
  readonly singleEdgeCuts: readonly ImportEdge[];
}

export interface ImportBoundaryEdgeCutsResult {
  readonly validatorVersion: typeof IMPORT_BOUNDARY_EDGE_CUTS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly pairs: readonly ImportBoundaryEdgeCutPair[];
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
    throw new Error(INVALID_INPUT);
  }
  const graph: Graph = new Map();
  let edges = 0;
  for (let i = 0; i < input.length; i++) {
    if (!(i in input)) throw new Error(INVALID_INPUT);
    const record = input[i];
    if (
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !validName(record.module) ||
      !Array.isArray(record.imports) ||
      graph.has(record.module)
    ) {
      throw new Error(INVALID_INPUT);
    }
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) throw new Error(INVALID_INPUT);
    for (let j = 0; j < record.imports.length; j++) {
      if (!(j in record.imports) || !validName(record.imports[j])) {
        throw new Error(INVALID_INPUT);
      }
    }
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareText));
  }
  for (const targets of graph.values()) {
    for (const target of targets) {
      if (!graph.has(target)) throw new Error(INVALID_INPUT);
    }
  }
  return new Map([...graph].sort(([a], [b]) => compareText(a, b)));
}

function normalizeModuleSet(input: readonly string[], base: Graph, head: Graph): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > MODULE_LIMIT) {
    throw new Error(INVALID_INPUT);
  }
  for (let i = 0; i < input.length; i++) {
    if (!(i in input)) throw new Error(INVALID_INPUT);
    const name = input[i];
    if (!validName(name) || !base.has(name) || !head.has(name)) {
      throw new Error(INVALID_INPUT);
    }
  }
  return [...new Set<string>(input as string[])].sort(compareText);
}

function buildEdgeSets(graph: Graph): Map<string, Set<string>> {
  const edgeSets = new Map<string, Set<string>>();
  for (const [module, targets] of graph) {
    edgeSets.set(module, new Set(targets));
  }
  return edgeSets;
}

function bfsPrevious(
  graph: Graph,
  start: string,
  budget: { work: number },
  skipEdge?: ImportEdge,
): Map<string, string | null> {
  const previous = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    for (const target of graph.get(node)!) {
      if (++budget.work > WORK_LIMIT) throw new Error(WORK_BUDGET_EXCEEDED);
      if (skipEdge && node === skipEdge.from && target === skipEdge.to) continue;
      if (previous.has(target)) continue;
      previous.set(target, node);
      queue.push(target);
    }
  }
  return previous;
}

function buildWitness(previous: Map<string, string | null>, target: string): string[] {
  const path: string[] = [];
  let current: string | null = target;
  while (current !== null) {
    path.push(current);
    current = previous.get(current) ?? null;
  }
  return path.reverse();
}

function findSingleEdgeCuts(
  head: Graph,
  baseEdges: Map<string, Set<string>>,
  entry: string,
  forbidden: string,
  witness: readonly string[],
  budget: { work: number },
): ImportEdge[] {
  const cuts: ImportEdge[] = [];
  // Any edge whose removal disconnects every entry -> forbidden path must lie on every witness.
  for (let i = 0; i < witness.length - 1; i++) {
    const from = witness[i]!;
    const to = witness[i + 1]!;
    if (baseEdges.get(from)?.has(to)) continue;
    const reachable = bfsPrevious(head, entry, budget, { from, to });
    if (!reachable.has(forbidden)) {
      cuts.push({ from, to });
    }
  }
  return cuts.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to));
}

export function findImportBoundaryEdgeCuts(
  input: ImportBoundaryEdgeCutsInput,
): ImportBoundaryEdgeCutsResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(INVALID_INPUT);
  }
  const base = normalizeGraph(input.base);
  const head = normalizeGraph(input.head);
  const entryModules = normalizeModuleSet(input.entryModules, base, head);
  const forbiddenModules = normalizeModuleSet(input.forbiddenModules, base, head);
  const baseEdges = buildEdgeSets(base);

  const budget = { work: 0 };
  const pairs: ImportBoundaryEdgeCutPair[] = [];
  try {
    for (const entry of entryModules) {
      const baseReachable = bfsPrevious(base, entry, budget);
      const headPrevious = bfsPrevious(head, entry, budget);
      for (const forbidden of forbiddenModules) {
        if (!headPrevious.has(forbidden) || baseReachable.has(forbidden)) continue;
        const witness = buildWitness(headPrevious, forbidden);
        const singleEdgeCuts = findSingleEdgeCuts(
          head,
          baseEdges,
          entry,
          forbidden,
          witness,
          budget,
        );
        pairs.push({ entry, forbidden, witness, singleEdgeCuts });
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === WORK_BUDGET_EXCEEDED) {
      return {
        validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'inconclusive',
        pairs: [],
      };
    }
    throw error;
  }

  return {
    validatorVersion: IMPORT_BOUNDARY_EDGE_CUTS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'complete',
    pairs,
  };
}
