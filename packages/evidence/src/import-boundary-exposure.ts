import type {
  DependencyCruiserViolation,
  ImportBoundarySnapshot,
  ImportModule,
} from './import-boundary-delta.js';

/**
 * Compares which caller-designated entry-point roots newly reach a
 * caller-supplied forbidden import edge `(rule, source, target)` across two
 * bounded, normalized import inventories. It does not extract imports, invoke
 * tools, select boundary policies, infer rules, or verify provenance.
 */
export const IMPORT_BOUNDARY_EXPOSURE_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const VIOLATION_LIMIT = 10000;
const NAME_LIMIT = 512;
const RULE_LIMIT = 128;

export interface ImportBoundaryExposureInput {
  readonly roots: readonly string[];
  readonly base: ImportBoundarySnapshot;
  readonly head: ImportBoundarySnapshot;
}

export interface ImportBoundaryExposure {
  readonly root: string;
  readonly rule: string;
  readonly source: string;
  readonly target: string;
  readonly violationStatus: 'new' | 'persistent';
  readonly witness: readonly string[];
}

export interface ImportBoundaryExposureResult {
  readonly validatorVersion: typeof IMPORT_BOUNDARY_EXPOSURE_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly incompleteSnapshots: readonly ('base' | 'head')[];
  readonly exposures: readonly ImportBoundaryExposure[];
}

type SortedGraph = Map<string, readonly string[]>;

interface NormalizedSnapshot {
  readonly complete: boolean;
  readonly graph: SortedGraph;
  readonly reverse: Map<string, readonly string[]>;
  readonly violations: Map<string, DependencyCruiserViolation>;
}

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

function validRuleName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= RULE_LIMIT &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  );
}

function normalizeRoots(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT) return invalid();
  const seen = new Set<string>();
  for (const root of input) {
    if (!validName(root)) return invalid();
    seen.add(root);
  }
  return [...seen].sort(compareText);
}

function normalizeModules(input: readonly ImportModule[]): {
  graph: SortedGraph;
  reverse: Map<string, readonly string[]>;
} {
  if (!Array.isArray(input) || input.length > MODULE_LIMIT) return invalid();
  const graph = new Map<string, string[]>();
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
      return invalid();
    edges += record.imports.length;
    if (edges > EDGE_LIMIT) return invalid();
    const targets = new Set<string>();
    for (const target of record.imports) {
      if (!validName(target)) return invalid();
      targets.add(target);
    }
    graph.set(record.module, [...targets].sort(compareText));
  }
  for (const targets of graph.values())
    for (const target of targets) if (!graph.has(target)) return invalid();

  const reverseBuckets = new Map<string, string[]>(
    [...graph.keys()].map((module) => [module, [] as string[]]),
  );
  for (const [module, targets] of graph)
    for (const target of targets) reverseBuckets.get(target)!.push(module);
  for (const callers of reverseBuckets.values()) callers.sort(compareText);

  return { graph, reverse: reverseBuckets };
}

function normalizeSnapshot(snapshot: ImportBoundarySnapshot): NormalizedSnapshot {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.violations) ||
    snapshot.violations.length > VIOLATION_LIMIT
  )
    return invalid();
  const { graph, reverse } = normalizeModules(snapshot.modules);
  const violations = new Map<string, DependencyCruiserViolation>();
  for (const entry of snapshot.violations) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validRuleName(entry.rule) ||
      !validName(entry.source) ||
      !validName(entry.target)
    )
      return invalid();
    const targets = graph.get(entry.source);
    if (!targets || !targets.includes(entry.target)) return invalid();
    const key = `${entry.rule}\0${entry.source}\0${entry.target}`;
    if (!violations.has(key)) {
      violations.set(key, { rule: entry.rule, source: entry.source, target: entry.target });
    }
  }
  return { complete: snapshot.complete, graph, reverse, violations };
}

/**
 * Computes shortest distances to `target` using reverse BFS in O(V + E).
 * Handles cycles without enumerating paths.
 */
function distancesTo(reverse: Map<string, readonly string[]>, target: string): Map<string, number> {
  const distance = new Map<string, number>([[target, 0]]);
  const queue = [target];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    const nextDistance = distance.get(current)! + 1;
    for (const caller of reverse.get(current)!) {
      if (distance.has(caller)) continue;
      distance.set(caller, nextDistance);
      queue.push(caller);
    }
  }
  return distance;
}

/**
 * Follows the lexicographically smallest shortest path from `root` to `source`
 * using precomputed distances and sorted adjacency lists, without enumerating
 * all shortest routes.
 */
function shortestWitness(
  graph: SortedGraph,
  distances: Map<string, number>,
  root: string,
  source: string,
  target: string,
): string[] {
  const witness = [root];
  let current = root;
  while (current !== source) {
    const targetDistance = distances.get(current)! - 1;
    const next = graph.get(current)!.find((neighbor) => distances.get(neighbor) === targetDistance);
    if (next === undefined) return invalid();
    witness.push(next);
    current = next;
  }
  witness.push(target);
  return witness;
}

function getDistances(
  cache: Map<string, Map<string, number>>,
  reverse: Map<string, readonly string[]>,
  source: string,
): Map<string, number> {
  let distances = cache.get(source);
  if (!distances) {
    distances = distancesTo(reverse, source);
    cache.set(source, distances);
  }
  return distances;
}

export function compareImportBoundaryExposure(
  input: ImportBoundaryExposureInput,
): ImportBoundaryExposureResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const roots = normalizeRoots(input.roots);
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);

  const incompleteSnapshots: ('base' | 'head')[] = [];
  if (!base.complete) incompleteSnapshots.push('base');
  if (!head.complete) incompleteSnapshots.push('head');
  if (incompleteSnapshots.length > 0) {
    return {
      validatorVersion: IMPORT_BOUNDARY_EXPOSURE_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteSnapshots,
      exposures: [],
    };
  }

  for (const root of roots) {
    if (!base.graph.has(root) || !head.graph.has(root)) return invalid();
  }

  const baseDistanceCache = new Map<string, Map<string, number>>();
  const headDistanceCache = new Map<string, Map<string, number>>();
  const exposures: ImportBoundaryExposure[] = [];

  for (const [key, violation] of head.violations) {
    const headDistances = getDistances(headDistanceCache, head.reverse, violation.source);
    const inBase = base.violations.has(key);
    const baseDistances = inBase
      ? getDistances(baseDistanceCache, base.reverse, violation.source)
      : undefined;

    for (const root of roots) {
      if (!headDistances.has(root)) continue;
      if (baseDistances?.has(root)) continue;
      exposures.push({
        root,
        rule: violation.rule,
        source: violation.source,
        target: violation.target,
        violationStatus: inBase ? 'persistent' : 'new',
        witness: shortestWitness(
          head.graph,
          headDistances,
          root,
          violation.source,
          violation.target,
        ),
      });
    }
  }

  exposures.sort(
    (a, b) =>
      compareText(a.root, b.root) ||
      compareText(a.rule, b.rule) ||
      compareText(a.source, b.source) ||
      compareText(a.target, b.target),
  );

  return {
    validatorVersion: IMPORT_BOUNDARY_EXPOSURE_VERSION,
    evidenceCeiling: 'static_tool',
    complete: true,
    incompleteSnapshots: [],
    exposures,
  };
}
