import { projectCargoWorkspaceGraph, type CargoMetadataInput } from './cargo-workspace-graph.js';

/** Compares bounded, caller-resolved Cargo feature graphs without invoking Cargo. */
export const CARGO_FEATURE_CYCLE_REACHABILITY_VERSION = '1.0.0';
const EDGE_LIMIT = 10000;
const ROOT_LIMIT = 1000;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;

export interface CargoFeatureReference {
  readonly packageId: string;
  readonly feature: string;
}

export interface CargoFeatureCycleSnapshot {
  readonly workspace: CargoMetadataInput;
  readonly featureEdges: readonly {
    readonly from: CargoFeatureReference;
    readonly to: CargoFeatureReference;
  }[];
  readonly roots: readonly CargoFeatureReference[];
}

export interface CargoFeatureCycleGroup {
  readonly status: 'pre_existing_reachable' | 'newly_reachable' | 'new_cycle' | 'dormant';
  readonly reachable: boolean;
  readonly members: readonly CargoFeatureReference[];
  readonly witness: readonly CargoFeatureReference[];
}

export type CargoFeatureCycleDiagnostic =
  | {
      readonly code: 'incomplete_workspace';
      readonly side: 'base' | 'head';
      readonly reason: string;
    }
  | { readonly code: 'unresolved_feature_package'; readonly side: 'base' | 'head' }
  | { readonly code: 'unknown_feature_root'; readonly side: 'base' | 'head' };

export interface CargoFeatureCycleReachabilityResult {
  readonly adapterVersion: typeof CARGO_FEATURE_CYCLE_REACHABILITY_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly diagnostics: readonly CargoFeatureCycleDiagnostic[];
  readonly groups: readonly CargoFeatureCycleGroup[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (ref: CargoFeatureReference): string => JSON.stringify([ref.packageId, ref.feature]);
const byRef = (a: CargoFeatureReference, b: CargoFeatureReference): number =>
  compare(key(a), key(b));
const invalid = (): never => {
  throw new Error('invalid cargo feature cycle input');
};
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    Array.from({ length: value.length }, (_, i) => i).every((i) => Object.hasOwn(value, i))
  );
}
function validRef(value: unknown): value is CargoFeatureReference {
  return (
    record(value) &&
    typeof value['packageId'] === 'string' &&
    value['packageId'].length > 0 &&
    value['packageId'].length <= 1024 &&
    typeof value['feature'] === 'string' &&
    value['feature'].length > 0 &&
    value['feature'].length <= FEATURE_NAME_LIMIT
  );
}

interface Graph {
  readonly adjacency: Map<string, string[]>;
  readonly refs: Map<string, CargoFeatureReference>;
  readonly roots: string[];
}
function normalize(
  snapshot: CargoFeatureCycleSnapshot,
  side: 'base' | 'head',
  diagnostics: CargoFeatureCycleDiagnostic[],
): Graph {
  if (
    !record(snapshot) ||
    !dense(snapshot.featureEdges) ||
    snapshot.featureEdges.length > EDGE_LIMIT ||
    !dense(snapshot.roots) ||
    snapshot.roots.length > ROOT_LIMIT
  )
    return invalid();
  const workspace = projectCargoWorkspaceGraph(snapshot.workspace);
  for (const reason of workspace.incompleteReasons)
    diagnostics.push({ code: 'incomplete_workspace', side, reason });
  const packageIds = new Set(snapshot.workspace.packages.map((pkg) => pkg.id));
  const refs = new Map<string, CargoFeatureReference>();
  const featuresByPackage = new Map<string, Set<string>>();
  const adjacency = new Map<string, Set<string>>();
  const roots: string[] = [];
  let unresolved = false;
  let unknownRoot = false;
  const addRef = (ref: CargoFeatureReference): string => {
    const id = key(ref);
    refs.set(id, { packageId: ref.packageId, feature: ref.feature });
    const packageFeatures = featuresByPackage.get(ref.packageId) ?? new Set<string>();
    packageFeatures.add(ref.feature);
    if (packageFeatures.size > FEATURE_LIMIT) return invalid();
    featuresByPackage.set(ref.packageId, packageFeatures);
    if (!adjacency.has(id)) adjacency.set(id, new Set());
    if (!packageIds.has(ref.packageId)) unresolved = true;
    return id;
  };
  for (const raw of snapshot.featureEdges) {
    if (!record(raw) || !validRef(raw['from']) || !validRef(raw['to'])) return invalid();
    adjacency.get(addRef(raw['from']))!.add(addRef(raw['to']));
  }
  for (const raw of snapshot.roots) {
    if (!validRef(raw)) return invalid();
    const id = addRef(raw);
    if (!packageIds.has(raw.packageId)) unknownRoot = true;
    roots.push(id);
  }
  if (unresolved) diagnostics.push({ code: 'unresolved_feature_package', side });
  if (unknownRoot) diagnostics.push({ code: 'unknown_feature_root', side });
  return {
    adjacency: new Map(
      [...adjacency].map(([id, next]) => [
        id,
        [...next].sort((a, b) => byRef(refs.get(a)!, refs.get(b)!)),
      ]),
    ),
    refs,
    roots: [...new Set(roots)].sort((a, b) => byRef(refs.get(a)!, refs.get(b)!)),
  };
}

function stronglyConnected(graph: Graph): string[][] {
  const nodes = [...graph.refs.keys()].sort((a, b) =>
    byRef(graph.refs.get(a)!, graph.refs.get(b)!),
  );
  const visited = new Set<string>();
  const finished: string[] = [];
  for (const start of nodes) {
    if (visited.has(start)) continue;
    visited.add(start);
    const stack: { id: string; nextIndex: number }[] = [{ id: start, nextIndex: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const next = graph.adjacency.get(frame.id) ?? [];
      if (frame.nextIndex < next.length) {
        const child = next[frame.nextIndex++]!;
        if (!visited.has(child)) {
          visited.add(child);
          stack.push({ id: child, nextIndex: 0 });
        }
      } else {
        finished.push(frame.id);
        stack.pop();
      }
    }
  }
  const reverse = new Map(nodes.map((node) => [node, [] as string[]]));
  for (const [from, targets] of graph.adjacency)
    for (const to of targets) reverse.get(to)!.push(from);
  for (const targets of reverse.values())
    targets.sort((a, b) => byRef(graph.refs.get(a)!, graph.refs.get(b)!));
  const assigned = new Set<string>();
  const components: string[][] = [];
  for (let i = finished.length - 1; i >= 0; i--) {
    const start = finished[i]!;
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const node = stack.pop()!;
      component.push(node);
      for (const previous of reverse.get(node) ?? [])
        if (!assigned.has(previous)) {
          assigned.add(previous);
          stack.push(previous);
        }
    }
    component.sort((a, b) => byRef(graph.refs.get(a)!, graph.refs.get(b)!));
    if (component.length > 1 || (graph.adjacency.get(start) ?? []).includes(start))
      components.push(component);
  }
  return components.sort((a, b) => byRef(graph.refs.get(a[0]!)!, graph.refs.get(b[0]!)!));
}

function path(
  graph: Graph,
  starts: readonly string[],
  target: string,
  allowed?: Set<string>,
): string[] | null {
  const queue = [...starts];
  const previous = new Map<string, string | null>(queue.map((id) => [id, null]));
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const node = queue[cursor]!;
    if (node === target) {
      const result: string[] = [];
      let at: string | null = node;
      while (at !== null) {
        result.push(at);
        at = previous.get(at) ?? null;
      }
      return result.reverse();
    }
    for (const next of graph.adjacency.get(node) ?? [])
      if ((!allowed || allowed.has(next)) && !previous.has(next)) {
        previous.set(next, node);
        queue.push(next);
      }
  }
  return null;
}
function reachableFromRoots(graph: Graph): Set<string> {
  const seen = new Set(graph.roots);
  const queue = [...graph.roots];
  for (let i = 0; i < queue.length; i++)
    for (const next of graph.adjacency.get(queue[i]!) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return seen;
}
function witness(graph: Graph, component: string[], reachable: Set<string>): string[] {
  const allowed = new Set(component);
  const start = component[0]!;
  const entryPath = path(graph, graph.roots, start);
  if (!entryPath || !reachable.has(start)) return [];
  const cyclePath = (graph.adjacency.get(start) ?? [])
    .filter((n) => allowed.has(n))
    .map((next) => {
      if (next === start) return [start, start];
      const tail = path(graph, [next], start, allowed);
      return tail ? [start, ...tail] : null;
    })
    .filter((p): p is string[] => p !== null)
    .sort(
      (a, b) =>
        a.length - b.length ||
        compare(
          a.map((x) => key(graph.refs.get(x)!)).join('|'),
          b.map((x) => key(graph.refs.get(x)!)).join('|'),
        ),
    )[0];
  return cyclePath ? [...entryPath.slice(0, -1), ...cyclePath] : [];
}

/** Reports deterministic feature SCCs and whether caller roots newly reach them. */
export function analyzeCargoFeatureCycleReachability(input: {
  readonly base: CargoFeatureCycleSnapshot;
  readonly head: CargoFeatureCycleSnapshot;
}): CargoFeatureCycleReachabilityResult {
  if (!record(input)) return invalid();
  const diagnostics: CargoFeatureCycleDiagnostic[] = [];
  const base = normalize(input.base, 'base', diagnostics);
  const head = normalize(input.head, 'head', diagnostics);
  const complete = diagnostics.length === 0;
  let groups: CargoFeatureCycleGroup[] = [];
  if (complete) {
    const before = stronglyConnected(base);
    const after = stronglyConnected(head);
    const beforeBySignature = new Map(before.map((component) => [component.join('\0'), component]));
    const wasReachable = reachableFromRoots(base);
    const nowReachable = reachableFromRoots(head);
    groups = after.map((component) => {
      const old = beforeBySignature.get(component.join('\0'));
      const reachable = component.some((id) => nowReachable.has(id));
      const oldReachable = Boolean(old?.some((id) => wasReachable.has(id)));
      const status = old
        ? oldReachable
          ? 'pre_existing_reachable'
          : reachable
            ? 'newly_reachable'
            : 'dormant'
        : reachable
          ? 'new_cycle'
          : 'dormant';
      const witnessIds = reachable ? witness(head, component, nowReachable) : [];
      return {
        status,
        reachable,
        members: component.map((id) => head.refs.get(id)!),
        witness: witnessIds.map((id) => head.refs.get(id)!),
      };
    });
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare(a.side, b.side) ||
      compare('reason' in a ? a.reason : '', 'reason' in b ? b.reason : ''),
  );
  return {
    adapterVersion: CARGO_FEATURE_CYCLE_REACHABILITY_VERSION,
    evidenceCeiling: 'static_tool',
    complete,
    diagnostics,
    groups,
  };
}
