import {
  compareCargoFeatureEdges,
  type CargoFeatureEdgeObservation,
  type CargoPackageCorrespondence,
} from './cargo-feature-edges.js';

/** Compares explicit Cargo feature forwarding graphs without invoking Cargo. */
export const CARGO_FEATURE_FORWARDING_LOSS_VERSION = '1.0.0';

const EDGE_LIMIT = 10000;
const ROOT_LIMIT = 1000;
const FEATURE_LIMIT = 256;
const TEXT_LIMIT = 128;

export interface CargoForwardingFeatureRef {
  readonly packageId: string;
  readonly feature: string;
}

export interface CargoFeatureForwardingSnapshot {
  readonly observation: CargoFeatureEdgeObservation;
  /** Caller-resolved feature forwarding edges, including `dep?/feature` semantics. */
  readonly featureEdges: readonly {
    readonly from: CargoForwardingFeatureRef;
    readonly to: CargoForwardingFeatureRef;
  }[];
  readonly roots: readonly CargoForwardingFeatureRef[];
  /** False means the supplied inventory cannot establish absence of forwarding. */
  readonly featureInventoryComplete: boolean;
}

export interface CargoFeatureForwardingLossInput {
  readonly base: CargoFeatureForwardingSnapshot;
  readonly head: CargoFeatureForwardingSnapshot;
  readonly correspondence: readonly CargoPackageCorrespondence[];
}

export interface CargoFeatureForwardingLossRecord {
  readonly root: { readonly canonicalPackageId: string; readonly feature: string };
  readonly lost: { readonly canonicalPackageId: string; readonly feature: string };
  readonly packageIds: { readonly base: string; readonly head: string };
  readonly sourceAttribution: {
    readonly base: CargoFeatureEdgeObservation['source'];
    readonly head: CargoFeatureEdgeObservation['source'];
  };
}

export interface CargoFeatureForwardingLossResult {
  readonly adapterVersion: typeof CARGO_FEATURE_FORWARDING_LOSS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly diagnostics: readonly ('incomplete_feature_inventory' | 'incomplete_dependency_graph')[];
  readonly losses: readonly CargoFeatureForwardingLossRecord[];
}

const invalid = (): never => {
  throw new Error('invalid cargo feature forwarding loss input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const refKey = (ref: CargoForwardingFeatureRef): string =>
  JSON.stringify([ref.packageId, ref.feature]);
const canonicalKey = (packageId: string, feature: string): string =>
  JSON.stringify([packageId, feature]);
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function dense(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    Array.from({ length: value.length }, (_, i) => i).every((i) => Object.hasOwn(value, i))
  );
}
function validRef(value: unknown): value is CargoForwardingFeatureRef {
  return (
    record(value) &&
    typeof value['packageId'] === 'string' &&
    value['packageId'].length > 0 &&
    value['packageId'].length <= 1024 &&
    typeof value['feature'] === 'string' &&
    value['feature'].length > 0 &&
    value['feature'].length <= TEXT_LIMIT
  );
}

interface Graph {
  readonly refs: Map<string, CargoForwardingFeatureRef>;
  readonly adjacency: Map<string, Set<string>>;
  readonly packageIds: Set<string>;
}
function graph(snapshot: CargoFeatureForwardingSnapshot): Graph {
  if (
    !record(snapshot) ||
    !dense(snapshot.featureEdges) ||
    snapshot.featureEdges.length > EDGE_LIMIT ||
    !dense(snapshot.roots) ||
    snapshot.roots.length > ROOT_LIMIT ||
    typeof snapshot.featureInventoryComplete !== 'boolean'
  )
    return invalid();
  const packages = new Set(snapshot.observation.metadata.packages.map((pkg) => pkg.id));
  const refs = new Map<string, CargoForwardingFeatureRef>();
  const adjacency = new Map<string, Set<string>>();
  const perPackage = new Map<string, Set<string>>();
  const add = (raw: unknown): string => {
    if (!validRef(raw)) return invalid();
    if (!packages.has(raw.packageId)) return invalid();
    const id = refKey(raw);
    refs.set(id, { packageId: raw.packageId, feature: raw.feature });
    const features = perPackage.get(raw.packageId) ?? new Set<string>();
    features.add(raw.feature);
    if (features.size > FEATURE_LIMIT) return invalid();
    perPackage.set(raw.packageId, features);
    if (!adjacency.has(id)) adjacency.set(id, new Set());
    return id;
  };
  for (const raw of snapshot.featureEdges) {
    if (!record(raw)) return invalid();
    adjacency.get(add(raw['from']))!.add(add(raw['to']));
  }
  for (const root of snapshot.roots) add(root);
  return { refs, adjacency, packageIds: packages };
}

function reachableFrom(graph: Graph, root: CargoForwardingFeatureRef): Set<string> {
  const start = refKey(root);
  const seen = new Set([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++)
    for (const next of graph.adjacency.get(queue[i]!) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return seen;
}

export function compareCargoFeatureForwardingLoss(
  input: CargoFeatureForwardingLossInput,
): CargoFeatureForwardingLossResult {
  if (!record(input) || !dense(input.correspondence) || input.correspondence.length > 2000)
    return invalid();
  const baseGraph = graph(input.base);
  const headGraph = graph(input.head);
  const edges = compareCargoFeatureEdges({
    base: input.base.observation,
    head: input.head.observation,
    correspondence: input.correspondence,
  });
  const diagnostics: CargoFeatureForwardingLossResult['diagnostics'][number][] = [];
  if (edges.status !== 'compared' || !edges.complete)
    diagnostics.push('incomplete_dependency_graph');
  if (!input.base.featureInventoryComplete || !input.head.featureInventoryComplete)
    diagnostics.push('incomplete_feature_inventory');
  if (diagnostics.length)
    return {
      adapterVersion: CARGO_FEATURE_FORWARDING_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: false,
      diagnostics,
      losses: [],
    };

  const baseToCanonical = new Map<string, string>();
  const headToCanonical = new Map<string, string>();
  const canonicalToBase = new Map<string, string>();
  const canonicalToHead = new Map<string, string>();
  for (const entry of input.correspondence) {
    if (
      !record(entry) ||
      typeof entry.canonicalId !== 'string' ||
      !entry.canonicalId ||
      entry.canonicalId.length > 256 ||
      (entry.basePackageId !== undefined &&
        (typeof entry.basePackageId !== 'string' || entry.basePackageId.length > 1024)) ||
      (entry.headPackageId !== undefined &&
        (typeof entry.headPackageId !== 'string' || entry.headPackageId.length > 1024))
    )
      return invalid();
    if (entry.basePackageId !== undefined) {
      if (baseToCanonical.has(entry.basePackageId) || canonicalToBase.has(entry.canonicalId))
        return invalid();
      baseToCanonical.set(entry.basePackageId, entry.canonicalId);
      canonicalToBase.set(entry.canonicalId, entry.basePackageId);
    }
    if (entry.headPackageId !== undefined) {
      if (headToCanonical.has(entry.headPackageId) || canonicalToHead.has(entry.canonicalId))
        return invalid();
      headToCanonical.set(entry.headPackageId, entry.canonicalId);
      canonicalToHead.set(entry.canonicalId, entry.headPackageId);
    }
  }
  const retained = [...canonicalToBase.keys()].filter((id) => canonicalToHead.has(id));
  const packageReach = (side: 'base' | 'head'): Set<string> => {
    const graph = new Map<string, Set<string>>();
    for (const edge of edges.edges) {
      const active =
        side === 'base'
          ? edge.status === 'present_in_both' || edge.status === 'removed'
          : edge.status !== 'removed';
      if (!active) continue;
      const from = side === 'base' ? edge.basePackageIds?.from : edge.headPackageIds?.from;
      const to = side === 'base' ? edge.basePackageIds?.to : edge.headPackageIds?.to;
      if (from && to) (graph.get(from) ?? (graph.set(from, new Set()), graph.get(from)!)).add(to);
    }
    const starts = (side === 'base' ? input.base.roots : input.head.roots).map(
      (root) => root.packageId,
    );
    const seen = new Set(starts);
    const queue = [...seen];
    for (let i = 0; i < queue.length; i++)
      for (const next of graph.get(queue[i]!) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
    return seen;
  };
  const baseReach = packageReach('base');
  const headReach = packageReach('head');
  const losses: CargoFeatureForwardingLossRecord[] = [];
  for (const rootId of retained) {
    const baseRoot = canonicalToBase.get(rootId)!;
    const headRoot = canonicalToHead.get(rootId)!;
    const baseRootFeatures = input.base.roots.filter((root) => root.packageId === baseRoot);
    for (const bRoot of baseRootFeatures) {
      const hRoot = input.head.roots.find(
        (root) => root.packageId === headRoot && root.feature === bRoot.feature,
      );
      if (!hRoot) continue;
      const baseFeatureReach = reachableFrom(baseGraph, bRoot);
      const headFeatureReach = reachableFrom(headGraph, hRoot);
      const reachableBasePackages = [...baseReach]
        .map((id) => baseToCanonical.get(id))
        .filter((id): id is string => id !== undefined);
      const reachableHeadPackages = [...headReach]
        .map((id) => headToCanonical.get(id))
        .filter((id): id is string => id !== undefined);
      for (const [key, ref] of baseGraph.refs) {
        if (!baseFeatureReach.has(key) || ref.packageId === baseRoot) continue;
        const canonical = baseToCanonical.get(ref.packageId);
        const headPackage = canonical ? canonicalToHead.get(canonical) : undefined;
        if (
          !canonical ||
          !headPackage ||
          !reachableBasePackages.includes(canonical) ||
          !reachableHeadPackages.includes(canonical)
        )
          continue;
        const headKey = refKey({ packageId: headPackage, feature: ref.feature });
        if (headFeatureReach.has(headKey)) continue;
        losses.push({
          root: { canonicalPackageId: rootId, feature: bRoot.feature },
          lost: { canonicalPackageId: canonical, feature: ref.feature },
          packageIds: { base: ref.packageId, head: headPackage },
          sourceAttribution: {
            base: input.base.observation.source,
            head: input.head.observation.source,
          },
        });
      }
    }
  }
  const unique = new Map(
    losses.map((loss) => [
      canonicalKey(
        `${loss.root.canonicalPackageId}:${loss.root.feature}`,
        `${loss.lost.canonicalPackageId}:${loss.lost.feature}`,
      ),
      loss,
    ]),
  );
  const sorted = [...unique.values()].sort(
    (a, b) =>
      compare(a.root.canonicalPackageId, b.root.canonicalPackageId) ||
      compare(a.root.feature, b.root.feature) ||
      compare(a.lost.canonicalPackageId, b.lost.canonicalPackageId) ||
      compare(a.lost.feature, b.lost.feature),
  );
  return {
    adapterVersion: CARGO_FEATURE_FORWARDING_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: edges.evidenceLevel,
    status: 'compared',
    complete: true,
    diagnostics: [],
    losses: sorted,
  };
}
