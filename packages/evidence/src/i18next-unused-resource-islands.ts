import {
  I18NEXT_NESTING_CYCLE_LIMITS,
  type I18nextNestingEdge,
  type I18nextResourceKey,
} from './i18next-nesting-cycles.js';

/** Detects retained i18next resource islands disconnected from explicit call-site roots. */
export const I18NEXT_UNUSED_RESOURCE_ISLANDS_VERSION = '1.0.0';
export const I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS = I18NEXT_NESTING_CYCLE_LIMITS;

export type I18nextUnusedResourceEdge = I18nextNestingEdge;

export type I18nextUnusedResourceRoot =
  | { readonly key: I18nextResourceKey; readonly kind?: 'static' }
  | { readonly kind: 'dynamic'; readonly key?: never };

export interface I18nextResourceGraphSnapshot {
  /** Complete or partial inventory of normalized resource keys. */
  readonly keys: readonly I18nextResourceKey[];
  /** Explicit nesting edges emitted by a trusted static parser. */
  readonly edges: readonly I18nextUnusedResourceEdge[];
  /** Explicit translation call sites supplied by the caller. */
  readonly roots: readonly I18nextUnusedResourceRoot[];
  readonly complete: boolean;
  /** True when fallback locale or namespace resolution could supply reachability. */
  readonly usesFallbackResolution?: boolean;
}

export interface I18nextUnusedResourceIslandsInput {
  readonly before: I18nextResourceGraphSnapshot;
  readonly after: I18nextResourceGraphSnapshot;
}

export type I18nextUnusedResourceUncertainty =
  'dynamic-reference' | 'fallback-resolution' | 'incomplete-inventory' | 'unresolved-target';

export interface I18nextUnusedResourceIsland {
  readonly keys: readonly I18nextResourceKey[];
  /** Shortest prior path from a caller-supplied before root into this island. */
  readonly priorRootWitness: readonly I18nextResourceKey[];
}

export interface I18nextUnusedResourceIslandsResult {
  readonly validatorVersion: typeof I18NEXT_UNUSED_RESOURCE_ISLANDS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly I18nextUnusedResourceUncertainty[];
  readonly islands: readonly I18nextUnusedResourceIsland[];
  /** Always false: static reachability never authorizes automatic deletion. */
  readonly automaticDeletionAllowed: false;
}

type Graph = Map<string, string[]>;
type KeyMap = Map<string, I18nextResourceKey>;

interface ParsedSnapshot {
  readonly keys: KeyMap;
  readonly graph: Graph;
  readonly roots: readonly string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function identity(
  raw: unknown,
  budget: { chars: number },
): { id: string; key: I18nextResourceKey } {
  if (!plain(raw)) throw new Error('invalid input');
  const { locale, namespace, keyPath } = raw;
  if (
    typeof locale !== 'string' ||
    !locale.trim() ||
    locale.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxLocaleLength ||
    typeof namespace !== 'string' ||
    !namespace.trim() ||
    namespace.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxNamespaceLength
  )
    throw new Error('invalid input');
  denseArray(keyPath);
  if (
    keyPath.length === 0 ||
    keyPath.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxPathSegments
  )
    throw new Error('invalid input');
  const path: string[] = [];
  for (const segment of keyPath) {
    if (
      typeof segment !== 'string' ||
      !segment ||
      segment.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxPathSegmentLength
    )
      throw new Error('invalid input');
    budget.chars += segment.length;
    path.push(segment);
  }
  budget.chars += locale.length + namespace.length;
  if (budget.chars > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  const key = { locale, namespace, keyPath: path };
  return { id: JSON.stringify([locale, namespace, path]), key };
}

function parseSnapshot(
  rawSnapshot: unknown,
  budget: { chars: number },
  uncertainty: Set<I18nextUnusedResourceUncertainty>,
): ParsedSnapshot {
  if (!plain(rawSnapshot) || typeof rawSnapshot.complete !== 'boolean') {
    throw new Error('invalid input');
  }
  if (
    rawSnapshot.usesFallbackResolution !== undefined &&
    typeof rawSnapshot.usesFallbackResolution !== 'boolean'
  ) {
    throw new Error('invalid input');
  }
  denseArray(rawSnapshot.keys);
  denseArray(rawSnapshot.edges);
  denseArray(rawSnapshot.roots);
  if (
    rawSnapshot.keys.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxKeys ||
    rawSnapshot.edges.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxEdges ||
    rawSnapshot.roots.length > I18NEXT_UNUSED_RESOURCE_ISLANDS_LIMITS.maxEdges
  ) {
    throw new Error('resource limit');
  }

  const keys: KeyMap = new Map();
  for (const rawKey of rawSnapshot.keys) {
    const parsed = identity(rawKey, budget);
    if (keys.has(parsed.id)) throw new Error('invalid input');
    keys.set(parsed.id, parsed.key);
  }

  const graph: Graph = new Map([...keys.keys()].sort(cmp).map((id) => [id, []]));
  if (!rawSnapshot.complete) uncertainty.add('incomplete-inventory');
  if (rawSnapshot.usesFallbackResolution) uncertainty.add('fallback-resolution');

  for (const rawEdge of rawSnapshot.edges) {
    if (!plain(rawEdge)) throw new Error('invalid input');
    const from = identity(rawEdge.from, budget).id;
    if (!keys.has(from)) {
      if (rawSnapshot.complete) throw new Error('invalid input');
      uncertainty.add('incomplete-inventory');
      continue;
    }
    if (rawEdge.kind === 'dynamic') {
      if (Object.hasOwn(rawEdge, 'to')) throw new Error('invalid input');
      uncertainty.add('dynamic-reference');
      continue;
    }
    if (rawEdge.kind !== undefined && rawEdge.kind !== 'static') {
      throw new Error('invalid input');
    }
    const to = identity(rawEdge.to, budget).id;
    if (!keys.has(to)) {
      uncertainty.add('unresolved-target');
      continue;
    }
    graph.get(from)!.push(to);
  }
  for (const targets of graph.values()) targets.sort(cmp);

  const rootSet = new Set<string>();
  for (const rawRoot of rawSnapshot.roots) {
    if (!plain(rawRoot)) throw new Error('invalid input');
    if (rawRoot.kind === 'dynamic') {
      if (Object.hasOwn(rawRoot, 'key')) throw new Error('invalid input');
      uncertainty.add('dynamic-reference');
      continue;
    }
    if (rawRoot.kind !== undefined && rawRoot.kind !== 'static') {
      throw new Error('invalid input');
    }
    const target = identity(rawRoot.key, budget).id;
    if (!keys.has(target)) {
      uncertainty.add('unresolved-target');
      continue;
    }
    rootSet.add(target);
  }

  return { keys, graph, roots: [...rootSet].sort(cmp) };
}

function reachableFromRoots(graph: Graph, roots: readonly string[]): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const root of roots) {
    if (!visited.has(root)) {
      visited.add(root);
      queue.push(root);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    for (const target of graph.get(node)!) {
      if (!visited.has(target)) {
        visited.add(target);
        queue.push(target);
      }
    }
  }
  return visited;
}

function disconnectedComponents(disconnected: readonly string[], afterGraph: Graph): string[][] {
  const allowed = new Set(disconnected);
  const undirected: Graph = new Map(disconnected.map((id) => [id, []]));
  for (const from of disconnected) {
    for (const to of afterGraph.get(from)!) {
      if (allowed.has(to)) {
        undirected.get(from)!.push(to);
        undirected.get(to)!.push(from);
      }
    }
  }
  for (const neighbors of undirected.values()) neighbors.sort(cmp);

  const assigned = new Set<string>();
  const components: string[][] = [];
  for (const start of disconnected) {
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length) {
      const node = stack.pop()!;
      component.push(node);
      for (const neighbor of undirected.get(node)!) {
        if (!assigned.has(neighbor)) {
          assigned.add(neighbor);
          stack.push(neighbor);
        }
      }
    }
    components.push(component.sort(cmp));
  }
  return components.sort((a, b) => cmp(a[0]!, b[0]!));
}

function priorRootWitness(
  beforeGraph: Graph,
  beforeRoots: readonly string[],
  component: readonly string[],
): string[] {
  const targets = new Set(component);
  const previous = new Map<string, string | null>();
  const queue: string[] = [];
  for (const root of beforeRoots) {
    if (targets.has(root)) return [root];
    if (!previous.has(root)) {
      previous.set(root, null);
      queue.push(root);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    for (const next of beforeGraph.get(node)!) {
      if (targets.has(next)) {
        const path = [next];
        let current: string | null = node;
        while (current !== null) {
          path.unshift(current);
          current = previous.get(current) ?? null;
        }
        return path;
      }
      if (!previous.has(next)) {
        previous.set(next, node);
        queue.push(next);
      }
    }
  }
  throw new Error('invalid graph');
}

export function analyzeI18nextUnusedResourceIslands(
  input: I18nextUnusedResourceIslandsInput,
): I18nextUnusedResourceIslandsResult {
  if (!plain(input)) throw new Error('invalid input');
  const budget = { chars: 0 };
  const uncertainty = new Set<I18nextUnusedResourceUncertainty>();
  const before = parseSnapshot(input.before, budget, uncertainty);
  const after = parseSnapshot(input.after, budget, uncertainty);
  const reasons = [...uncertainty].sort(cmp);

  if (reasons.length > 0) {
    return {
      validatorVersion: I18NEXT_UNUSED_RESOURCE_ISLANDS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'uncertain',
      uncertainty: reasons,
      islands: [],
      automaticDeletionAllowed: false,
    };
  }

  const beforeReachable = reachableFromRoots(before.graph, before.roots);
  const afterReachable = reachableFromRoots(after.graph, after.roots);
  const disconnected = [...beforeReachable]
    .filter((id) => after.keys.has(id) && !afterReachable.has(id))
    .sort(cmp);

  const islands = disconnectedComponents(disconnected, after.graph).map((component) => ({
    keys: component.map((id) => after.keys.get(id)!),
    priorRootWitness: priorRootWitness(before.graph, before.roots, component).map((id) =>
      before.keys.get(id)!,
    ),
  }));

  return {
    validatorVersion: I18NEXT_UNUSED_RESOURCE_ISLANDS_VERSION,
    evidenceLevel: 'static_tool',
    status: 'checked',
    uncertainty: [],
    islands,
    automaticDeletionAllowed: false,
  };
}
