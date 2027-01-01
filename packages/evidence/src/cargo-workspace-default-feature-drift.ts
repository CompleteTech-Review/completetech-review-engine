/** Compares caller-normalized Cargo feature activation snapshots without running Cargo. */
export const CARGO_WORKSPACE_DEFAULT_FEATURE_DRIFT_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const DECLARATION_LIMIT = 1000;
const FEATURE_LIMIT = 256;
const STRING_LIMIT = 1024;

export interface CargoDefaultFeatureRef {
  readonly packageId: string;
  readonly feature: string;
}

export interface CargoDefaultDependencyDeclaration {
  /** The normalized name visible to the consumer, including any rename. */
  readonly alias: string;
  readonly packageId: string;
  readonly defaultFeatures: boolean;
  readonly features: readonly string[];
  readonly kind?: 'normal' | 'dev' | 'build';
  readonly target?: string | null;
}

export interface CargoDefaultFeatureSnapshot {
  readonly profile: string;
  readonly consumerPackageId: string;
  readonly packages: readonly { readonly id: string; readonly name: string }[];
  readonly workspaceMembers: readonly string[];
  readonly resolvedPackageIds: readonly string[];
  readonly dependencies: readonly CargoDefaultDependencyDeclaration[];
  readonly featureEdges: readonly {
    readonly from: CargoDefaultFeatureRef;
    readonly to: CargoDefaultFeatureRef;
  }[];
}

export interface CargoDefaultFeatureCorrespondence {
  readonly canonicalId: string;
  readonly basePackageId: string;
  readonly headPackageId: string;
}

export interface CargoWorkspaceDefaultFeatureDriftInput {
  readonly base: CargoDefaultFeatureSnapshot;
  readonly head: CargoDefaultFeatureSnapshot;
  readonly correspondence: readonly CargoDefaultFeatureCorrespondence[];
  readonly consumerId: string;
}

export interface CargoDefaultFeatureLostRecord {
  readonly consumerId: string;
  readonly packageId: string;
  readonly canonicalPackageId: string;
  readonly feature: string;
  readonly formerActivationPath: readonly CargoDefaultFeatureRef[];
}

export interface CargoWorkspaceDefaultFeatureDriftResult {
  readonly adapterVersion: typeof CARGO_WORKSPACE_DEFAULT_FEATURE_DRIFT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly diagnostics: readonly (
    'profile_mismatch' | 'incomplete_resolution' | 'ambiguous_comparison'
  )[];
  readonly lostFeatures: readonly CargoDefaultFeatureLostRecord[];
}

type Graph = {
  adjacency: Map<string, Set<string>>;
  refs: Map<string, CargoDefaultFeatureRef>;
  roots: Set<string>;
  defaultRoots: Set<string>;
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (ref: CargoDefaultFeatureRef): string => JSON.stringify([ref.packageId, ref.feature]);
const invalid = (): never => {
  throw new Error('invalid cargo default feature drift input');
};
const record = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] =>
  Array.isArray(v) &&
  Array.from({ length: v.length }, (_, i) => Object.hasOwn(v, i)).every(Boolean);
const bounded = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= STRING_LIMIT;

function makeGraph(raw: unknown): { graph: Graph; complete: boolean } {
  if (!record(raw)) return invalid();
  const packages = raw['packages'];
  const members = raw['workspaceMembers'];
  const resolved = raw['resolvedPackageIds'];
  const declarations = raw['dependencies'];
  const edges = raw['featureEdges'];
  const consumer = raw['consumerPackageId'];
  if (
    !bounded(raw['profile']) ||
    !bounded(consumer) ||
    !dense(packages) ||
    packages.length > PACKAGE_LIMIT ||
    !dense(members) ||
    members.length > PACKAGE_LIMIT ||
    !dense(resolved) ||
    resolved.length > PACKAGE_LIMIT ||
    !dense(declarations) ||
    declarations.length > DECLARATION_LIMIT ||
    !dense(edges) ||
    edges.length > EDGE_LIMIT
  )
    return invalid();
  const ids = new Set<string>();
  for (const p of packages) {
    if (!record(p) || !bounded(p['id']) || !bounded(p['name']) || ids.has(p['id']))
      return invalid();
    ids.add(p['id']);
  }
  const memberSet = new Set<string>();
  for (const id of members) {
    if (!bounded(id) || memberSet.has(id)) return invalid();
    memberSet.add(id);
  }
  const resolvedSet = new Set<string>();
  for (const id of resolved) {
    if (!bounded(id) || resolvedSet.has(id)) return invalid();
    resolvedSet.add(id);
  }
  if (!memberSet.has(consumer)) return invalid();
  let complete =
    ids.has(consumer) &&
    [...memberSet].every((id) => ids.has(id) && resolvedSet.has(id)) &&
    resolvedSet.has(consumer);
  const refs = new Map<string, CargoDefaultFeatureRef>();
  const adjacency = new Map<string, Set<string>>();
  const roots = new Set<string>();
  const defaultRoots = new Set<string>();
  const add = (v: unknown): string => {
    if (
      !record(v) ||
      !bounded(v['packageId']) ||
      !bounded(v['feature']) ||
      v['feature'].length > 128
    )
      return invalid();
    const ref = { packageId: v['packageId'], feature: v['feature'] };
    const k = key(ref);
    refs.set(k, ref);
    if (!adjacency.has(k)) adjacency.set(k, new Set());
    if (!ids.has(ref.packageId) || !resolvedSet.has(ref.packageId)) complete = false;
    return k;
  };
  const declarationKeys = new Set<string>();
  for (const d of declarations) {
    if (
      !record(d) ||
      !bounded(d['alias']) ||
      !bounded(d['packageId']) ||
      typeof d['defaultFeatures'] !== 'boolean' ||
      !dense(d['features']) ||
      d['features'].length > FEATURE_LIMIT
    )
      return invalid();
    if (d['kind'] !== undefined && !['normal', 'dev', 'build'].includes(String(d['kind'])))
      return invalid();
    if (d['target'] !== undefined && d['target'] !== null && !bounded(d['target']))
      return invalid();
    const declarationKey = `${d['alias']}\0${d['kind'] ?? 'normal'}\0${d['target'] ?? ''}`;
    if (declarationKeys.has(declarationKey)) return invalid();
    declarationKeys.add(declarationKey);
    if (!ids.has(d['packageId']) || !resolvedSet.has(d['packageId'])) complete = false;
    const requested = new Set<string>();
    for (const f of d['features']) {
      if (!bounded(f) || f.length > 128) return invalid();
      requested.add(f);
    }
    const requestedFeatures = [...requested].sort(cmp);
    if (d['defaultFeatures']) {
      const root = add({ packageId: d['packageId'], feature: 'default' });
      roots.add(root);
      defaultRoots.add(root);
    }
    for (const feature of requestedFeatures) roots.add(add({ packageId: d['packageId'], feature }));
  }
  for (const edge of edges) {
    if (!record(edge)) return invalid();
    adjacency.get(add(edge['from']))!.add(add(edge['to']));
  }
  return { graph: { adjacency, refs, roots, defaultRoots }, complete };
}

function paths(
  graph: Graph,
  selectedRoots: ReadonlySet<string> = graph.roots,
): Map<string, string[]> {
  const starts = [...selectedRoots].sort((a, b) =>
    cmp(key(graph.refs.get(a)!), key(graph.refs.get(b)!)),
  );
  const previous = new Map<string, string | null>();
  const queue: string[] = [];
  for (const root of starts)
    if (!previous.has(root)) {
      previous.set(root, null);
      queue.push(root);
    }
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]!;
    const next = [...(graph.adjacency.get(node) ?? [])].sort((a, b) =>
      cmp(key(graph.refs.get(a)!), key(graph.refs.get(b)!)),
    );
    for (const child of next)
      if (!previous.has(child)) {
        previous.set(child, node);
        queue.push(child);
      }
  }
  const result = new Map<string, string[]>();
  for (const node of queue) {
    const path: string[] = [];
    let at: string | null = node;
    while (at !== null) {
      path.push(at);
      at = previous.get(at) ?? null;
    }
    result.set(node, path.reverse());
  }
  return result;
}

/** Reports base default activations that disappear from a retained consumer in the same profile. */
export function compareCargoWorkspaceDefaultFeatureDrift(
  input: CargoWorkspaceDefaultFeatureDriftInput,
): CargoWorkspaceDefaultFeatureDriftResult {
  if (
    !record(input) ||
    !bounded(input['consumerId']) ||
    !dense(input['correspondence']) ||
    input['correspondence'].length > PACKAGE_LIMIT
  )
    return invalid();
  const base = makeGraph(input['base']);
  const head = makeGraph(input['head']);
  const diagnostics = new Set<
    'profile_mismatch' | 'incomplete_resolution' | 'ambiguous_comparison'
  >();
  if (input.base.profile !== input.head.profile) diagnostics.add('profile_mismatch');
  if (!base.complete || !head.complete) diagnostics.add('incomplete_resolution');
  if (diagnostics.size)
    return {
      adapterVersion: CARGO_WORKSPACE_DEFAULT_FEATURE_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: false,
      diagnostics: [...diagnostics].sort(cmp),
      lostFeatures: [],
    };
  const b2c = new Map<string, string>();
  const h2c = new Map<string, string>();
  const c2b = new Map<string, string>();
  const c2h = new Map<string, string>();
  for (const c of input.correspondence) {
    if (
      !record(c) ||
      !bounded(c['canonicalId']) ||
      !bounded(c['basePackageId']) ||
      !bounded(c['headPackageId'])
    )
      return invalid();
    if (
      (b2c.has(c.basePackageId) && b2c.get(c.basePackageId) !== c.canonicalId) ||
      (h2c.has(c.headPackageId) && h2c.get(c.headPackageId) !== c.canonicalId) ||
      (c2b.has(c.canonicalId) && c2b.get(c.canonicalId) !== c.basePackageId) ||
      (c2h.has(c.canonicalId) && c2h.get(c.canonicalId) !== c.headPackageId)
    )
      diagnostics.add('ambiguous_comparison');
    b2c.set(c.basePackageId, c.canonicalId);
    h2c.set(c.headPackageId, c.canonicalId);
    c2b.set(c.canonicalId, c.basePackageId);
    c2h.set(c.canonicalId, c.headPackageId);
  }
  if (
    !c2b.has(input.consumerId) ||
    !c2h.has(input.consumerId) ||
    c2b.get(input.consumerId) !== input.base.consumerPackageId ||
    c2h.get(input.consumerId) !== input.head.consumerPackageId
  )
    diagnostics.add('ambiguous_comparison');
  const basePaths = paths(base.graph, base.graph.defaultRoots);
  const headPaths = paths(head.graph);
  if (
    [...basePaths.keys()].some((k) => !b2c.has(base.graph.refs.get(k)!.packageId)) ||
    [...headPaths.keys()].some((k) => !h2c.has(head.graph.refs.get(k)!.packageId))
  )
    diagnostics.add('ambiguous_comparison');
  if (diagnostics.size)
    return {
      adapterVersion: CARGO_WORKSPACE_DEFAULT_FEATURE_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: false,
      diagnostics: [...diagnostics].sort(cmp),
      lostFeatures: [],
    };
  const headReachable = new Set(
    [...headPaths.keys()].map(
      (k) => `${h2c.get(head.graph.refs.get(k)!.packageId)}\0${head.graph.refs.get(k)!.feature}`,
    ),
  );
  const lostFeatures: CargoDefaultFeatureLostRecord[] = [];
  for (const [k, path] of basePaths) {
    const ref = base.graph.refs.get(k)!;
    const canonicalPackageId = b2c.get(ref.packageId)!;
    if (headReachable.has(`${canonicalPackageId}\0${ref.feature}`)) continue;
    lostFeatures.push({
      consumerId: input.consumerId,
      packageId: ref.packageId,
      canonicalPackageId,
      feature: ref.feature,
      formerActivationPath: path.map((node) => base.graph.refs.get(node)!),
    });
  }
  lostFeatures.sort(
    (a, b) =>
      cmp(a.canonicalPackageId, b.canonicalPackageId) ||
      cmp(a.feature, b.feature) ||
      cmp(JSON.stringify(a.formerActivationPath), JSON.stringify(b.formerActivationPath)),
  );
  return {
    adapterVersion: CARGO_WORKSPACE_DEFAULT_FEATURE_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    diagnostics: [],
    lostFeatures,
  };
}
