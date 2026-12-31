/** Compares complete caller-normalized graphs; it does not extract imports or verify provenance. */
export const IMPORT_CYCLE_EDGE_ADDITIONS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const WORK_LIMIT = 50_000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportCycleEdgeAddition {
  readonly from: string;
  readonly to: string;
  /** Directed cycle beginning with from -> to and returning to from. */
  readonly witness: readonly string[];
}

type Graph = Map<string, string[]>;

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalize(input: readonly ImportModule[]): Graph {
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
    )
      throw new Error('invalid normalized input');
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) throw new Error('invalid normalized input');
    for (const target of record.imports)
      if (!validName(target)) throw new Error('invalid normalized input');
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort());
  }
  for (const targets of graph.values())
    for (const target of targets)
      if (!graph.has(target)) throw new Error('invalid normalized input');
  return new Map([...graph].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function returnPath(
  graph: Graph,
  from: string,
  to: string,
  budget: { work: number },
): string[] | null {
  if (from === to) return [from];
  const queue = [from];
  const previous = new Map<string, string | null>([[from, null]]);
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    for (const target of graph.get(node)!) {
      if (++budget.work > WORK_LIMIT) throw new Error('work budget exceeded');
      if (previous.has(target)) continue;
      previous.set(target, node);
      if (target === to) {
        const path = [to];
        while (path[0] !== from) path.unshift(previous.get(path[0]!)!);
        return path;
      }
      queue.push(target);
    }
  }
  return null;
}

export function compareImportCycleEdgeAdditions(input: {
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
}): {
  readonly validatorVersion: typeof IMPORT_CYCLE_EDGE_ADDITIONS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'budget_exceeded';
  readonly additions: readonly ImportCycleEdgeAddition[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  const base = normalize(input.base);
  const head = normalize(input.head);
  const additions: ImportCycleEdgeAddition[] = [];
  const budget = { work: 0 };
  try {
    for (const [from, targets] of head) {
      for (const to of targets) {
        if (base.get(from)?.includes(to)) continue;
        const path = returnPath(head, to, from, budget);
        if (path) additions.push({ from, to, witness: [from, ...path] });
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'work budget exceeded')
      return {
        validatorVersion: IMPORT_CYCLE_EDGE_ADDITIONS_VERSION,
        evidenceCeiling: 'static_tool',
        status: 'budget_exceeded',
        additions: [],
      };
    throw error;
  }
  return {
    validatorVersion: IMPORT_CYCLE_EDGE_ADDITIONS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'complete',
    additions,
  };
}
