/** Compares normalized import distances; it does not inspect or execute source. */
export const IMPORT_ENTRYPOINT_DISTANCE_VERSION = '1.0.0';

const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const NAME_LIMIT = 512;
const WORK_LIMIT = 100_000;

export interface ImportDistanceModule {
  readonly module: string;
  readonly imports: readonly string[];
}

export interface ImportDistanceSnapshot {
  /** True only when the normalized module inventory is complete. */
  readonly complete: boolean;
  readonly modules: readonly ImportDistanceModule[];
}

export interface ImportEntrypointDistanceInput {
  readonly base: ImportDistanceSnapshot;
  readonly head: ImportDistanceSnapshot;
  readonly entrypoints: readonly string[];
}

export interface DirectImportTransition {
  readonly entrypoint: string;
  readonly target: string;
  /** Deterministic shortest path from entrypoint to target in base. */
  readonly previousWitness: readonly string[];
  readonly newEdge: { readonly source: string; readonly target: string };
}

export interface ImportEntrypointDistanceResult {
  readonly validatorVersion: typeof IMPORT_ENTRYPOINT_DISTANCE_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ('incomplete-input' | 'unresolved-module' | 'work-limit')[];
  readonly directTransitions: readonly DirectImportTransition[];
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

function normalizeSnapshot(snapshot: ImportDistanceSnapshot): Graph | null {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.modules)
  ) {
    throw new Error('invalid normalized input');
  }
  if (!snapshot.complete) return null;
  if (snapshot.modules.length > MODULE_LIMIT) throw new Error('invalid normalized input');

  const graph: Graph = new Map();
  let edges = 0;
  for (const record of snapshot.modules) {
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
    for (const target of record.imports) {
      if (!validName(target)) throw new Error('invalid normalized input');
    }
    graph.set(record.module, [...new Set<string>(record.imports as string[])].sort(compareText));
  }
  return new Map([...graph].sort(([a], [b]) => compareText(a, b)));
}

function inconclusive(
  diagnostics: ImportEntrypointDistanceResult['diagnostics'][number],
): ImportEntrypointDistanceResult {
  return {
    validatorVersion: IMPORT_ENTRYPOINT_DISTANCE_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'inconclusive',
    diagnostics: [diagnostics],
    directTransitions: [],
  };
}

function shortestPaths(
  graph: Graph,
  entry: string,
  budget: { remaining: number },
): Map<string, string | null> | null {
  const previous = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  for (let index = 0; index < queue.length; index++) {
    if (--budget.remaining < 0) return null;
    const node = queue[index]!;
    for (const target of graph.get(node)!) {
      if (--budget.remaining < 0) return null;
      if (!previous.has(target)) {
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

export function compareImportEntrypointDistance(
  input: ImportEntrypointDistanceInput,
): ImportEntrypointDistanceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (!base || !head) return inconclusive('incomplete-input');
  if (
    !Array.isArray(input.entrypoints) ||
    input.entrypoints.length === 0 ||
    input.entrypoints.length > MODULE_LIMIT
  ) {
    throw new Error('invalid normalized input');
  }
  for (const entry of input.entrypoints) {
    if (!validName(entry)) throw new Error('invalid normalized input');
  }
  const entries = [...new Set<string>(input.entrypoints as string[])].sort(compareText);
  if (entries.some((entry) => !base.has(entry) || !head.has(entry))) {
    return inconclusive('unresolved-module');
  }
  for (const graph of [base, head]) {
    for (const targets of graph.values()) {
      if (targets.some((target) => !graph.has(target))) return inconclusive('unresolved-module');
    }
  }

  const retained = [...base.keys()].filter((module) => head.has(module));
  const budget = { remaining: WORK_LIMIT };
  const transitions: DirectImportTransition[] = [];
  for (const entrypoint of entries) {
    const before = shortestPaths(base, entrypoint, budget);
    if (!before) return inconclusive('work-limit');
    const after = shortestPaths(head, entrypoint, budget);
    if (!after) return inconclusive('work-limit');
    const direct = new Set(head.get(entrypoint)!);
    for (const target of retained) {
      if (target === entrypoint || !direct.has(target) || after.get(target) !== entrypoint)
        continue;
      const priorPath = before.has(target) ? witness(before, target) : [];
      if (priorPath.length < 3) continue;
      transitions.push({
        entrypoint,
        target,
        previousWitness: priorPath,
        newEdge: { source: entrypoint, target },
      });
    }
  }
  transitions.sort(
    (a, b) => compareText(a.entrypoint, b.entrypoint) || compareText(a.target, b.target),
  );
  return {
    validatorVersion: IMPORT_ENTRYPOINT_DISTANCE_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'complete',
    diagnostics: [],
    directTransitions: transitions,
  };
}
