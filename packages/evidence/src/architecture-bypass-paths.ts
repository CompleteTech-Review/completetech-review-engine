/** Compares complete caller-normalized graphs; it does not extract imports or verify provenance. */
export const ARCHITECTURE_BYPASS_PATHS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;

export interface ImportModule {
  readonly module: string;
  readonly imports: readonly string[];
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

function shortestPath(
  graph: Map<string, string[]>,
  source: string,
  destination: string,
  intermediaries: Set<string>,
): string[] | undefined {
  const queue = [source];
  const previous = new Map<string, string | null>([[source, null]]);
  for (let index = 0; index < queue.length; index++) {
    const module = queue[index]!;
    if (module === destination) break;
    for (const next of graph.get(module)!) {
      if (intermediaries.has(next) || previous.has(next)) continue;
      previous.set(next, module);
      queue.push(next);
    }
  }
  if (!previous.has(destination)) return undefined;
  const path: string[] = [];
  let current: string | null = destination;
  while (current !== null) {
    path.push(current);
    current = previous.get(current)!;
  }
  return path.reverse();
}

/** Finds a newly introduced source-to-destination path that avoids every allowed intermediary. */
export function compareArchitectureBypassPaths(input: {
  readonly source: string;
  readonly destination: string;
  readonly allowedIntermediaries: readonly string[];
  readonly base: readonly ImportModule[];
  readonly head: readonly ImportModule[];
}): {
  readonly validatorVersion: typeof ARCHITECTURE_BYPASS_PATHS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly source: string;
  readonly destination: string;
  readonly witness: readonly string[] | null;
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validName(input.source) ||
    !validName(input.destination) ||
    input.source === input.destination ||
    !Array.isArray(input.allowedIntermediaries) ||
    input.allowedIntermediaries.length > MODULE_LIMIT
  )
    return invalid();
  const allowed = new Set<string>();
  for (const intermediary of input.allowedIntermediaries) {
    if (!validName(intermediary) || allowed.has(intermediary)) return invalid();
    allowed.add(intermediary);
  }
  const base = normalize(input.base);
  const head = normalize(input.head);
  for (const graph of [base, head])
    if (!graph.has(input.source) || !graph.has(input.destination)) return invalid();

  const before = shortestPath(base, input.source, input.destination, allowed);
  const after = shortestPath(head, input.source, input.destination, allowed);
  return {
    validatorVersion: ARCHITECTURE_BYPASS_PATHS_VERSION,
    evidenceCeiling: 'static_tool',
    source: input.source,
    destination: input.destination,
    witness: after && !before ? after : null,
  };
}
