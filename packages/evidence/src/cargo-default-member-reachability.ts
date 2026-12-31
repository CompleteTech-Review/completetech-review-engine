import {
  projectCargoWorkspaceGraph,
  type CargoMetadataDep,
  type CargoMetadataInput,
  type CargoMetadataNode,
} from './cargo-workspace-graph.js';

/** Compares decoded Cargo metadata only; it never invokes Cargo. */
export const CARGO_DEFAULT_MEMBER_REACHABILITY_VERSION = '1.0.0';
const MEMBER_LIMIT = 1000;
const PATH_LIMIT = 1000;

interface CargoDefaultMemberDep extends CargoMetadataDep {
  readonly dep_kinds?: readonly { readonly kind?: 'normal' | 'dev' | 'build' | null }[] | null;
}

interface CargoDefaultMemberNode extends Omit<CargoMetadataNode, 'deps'> {
  readonly deps?: readonly CargoDefaultMemberDep[];
}

export interface CargoDefaultMemberMetadata extends Omit<CargoMetadataInput, 'resolve'> {
  readonly workspace_default_members?: readonly string[];
  readonly resolve?: { readonly nodes: readonly CargoDefaultMemberNode[] } | null;
}

export interface CargoDefaultMemberLoss {
  readonly crate: string;
  readonly kind: 'removed_default_root_still_reached' | 'surviving_crate_unreachable';
  readonly priorPath: readonly string[];
}

export type CargoDefaultMemberDiagnostic =
  | { readonly code: 'default_members_absent'; readonly side: 'base' | 'head' }
  | { readonly code: 'incomplete_graph'; readonly side: 'base' | 'head'; readonly reason: string }
  | { readonly code: 'unresolved_default_member'; readonly side: 'base' | 'head' }
  | { readonly code: 'ambiguous_cross_version_identity'; readonly crate: string };

export interface CargoDefaultMemberReachabilityResult {
  readonly adapterVersion: typeof CARGO_DEFAULT_MEMBER_REACHABILITY_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly CargoDefaultMemberDiagnostic[];
  readonly losses: readonly CargoDefaultMemberLoss[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid cargo default member input');
};

function projectMetadata(metadata: CargoDefaultMemberMetadata): {
  readonly metadata: CargoMetadataInput;
  readonly missingDepKinds: boolean;
} {
  if (metadata.resolve === undefined || metadata.resolve === null)
    return { metadata, missingDepKinds: false };

  let missingDepKinds = false;
  const nodes = metadata.resolve.nodes.map((node) => {
    if (node.deps === undefined) {
      if (node.dependencies !== undefined) missingDepKinds = true;
      return node;
    }
    const deps: CargoMetadataDep[] = [];
    for (const dep of node.deps) {
      const kinds = dep.dep_kinds;
      if (kinds === undefined || kinds === null) {
        missingDepKinds = true;
        deps.push(dep);
        continue;
      }
      if (!Array.isArray(kinds)) return invalid();
      if (kinds.length === 0) {
        missingDepKinds = true;
        deps.push(dep);
        continue;
      }
      if (kinds.length > 32) return invalid();
      let reachesDefaultBuild = false;
      for (const entry of kinds) {
        if (!isRecord(entry)) return invalid();
        const kind = entry['kind'];
        if (
          kind !== undefined &&
          kind !== null &&
          kind !== 'normal' &&
          kind !== 'dev' &&
          kind !== 'build'
        )
          return invalid();
        if (kind !== 'dev') reachesDefaultBuild = true;
      }
      if (reachesDefaultBuild) deps.push(dep);
    }
    return { ...node, deps };
  });
  return { metadata: { ...metadata, resolve: { nodes } }, missingDepKinds };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function shortestPaths(
  modules: readonly { readonly module: string; readonly imports: readonly string[] }[],
  roots: readonly string[],
): Map<string, string[]> {
  const graph = new Map(modules.map(({ module, imports }) => [module, imports]));
  const paths = new Map<string, string[]>();
  const queue: string[] = [];
  for (const root of [...new Set(roots)].sort(compare)) {
    if (graph.has(root) && !paths.has(root)) {
      paths.set(root, [root]);
      queue.push(root);
    }
  }
  for (let index = 0; index < queue.length; index++) {
    const from = queue[index]!;
    for (const to of [...(graph.get(from) ?? [])].sort(compare)) {
      if (paths.has(to)) continue;
      paths.set(to, [...paths.get(from)!, to]);
      queue.push(to);
    }
  }
  return paths;
}

function labelsById(input: CargoDefaultMemberMetadata): Map<string, string> {
  return new Map(input.packages.map(({ id, name }) => [id, name]));
}

/** Finds workspace crates reachable from prior default roots that lose that coverage. */
export function compareCargoDefaultMemberReachability(input: {
  readonly base: CargoDefaultMemberMetadata;
  readonly head: CargoDefaultMemberMetadata;
}): CargoDefaultMemberReachabilityResult {
  if (!isRecord(input) || !isRecord(input['base']) || !isRecord(input['head'])) return invalid();
  const sides = [
    ['base', input.base],
    ['head', input.head],
  ] as const;
  const diagnostics: CargoDefaultMemberDiagnostic[] = [];
  const graphs = new Map<'base' | 'head', ReturnType<typeof projectCargoWorkspaceGraph>>();
  const roots = new Map<'base' | 'head', string[]>();
  const labels = new Map<'base' | 'head', Map<string, string>>();

  for (const [side, metadata] of sides) {
    const defaultMembers = metadata.workspace_default_members;
    if (
      defaultMembers !== undefined &&
      (!Array.isArray(defaultMembers) ||
        defaultMembers.length > MEMBER_LIMIT ||
        defaultMembers.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 1024))
    )
      return invalid();
    const projected = projectMetadata(metadata);
    const graph = projectCargoWorkspaceGraph(projected.metadata);
    graphs.set(side, graph);
    const sideLabels = labelsById(metadata);
    labels.set(side, sideLabels);
    if (defaultMembers === undefined) {
      diagnostics.push({ code: 'default_members_absent', side });
      continue;
    }
    const names: string[] = [];
    let unresolved = false;
    for (const id of defaultMembers) {
      const name = sideLabels.get(id);
      if (name === undefined || !metadata.workspace_members.includes(id)) unresolved = true;
      else names.push(name);
    }
    if (unresolved) diagnostics.push({ code: 'unresolved_default_member', side });
    roots.set(side, names);
    if (!graph.complete)
      for (const reason of graph.incompleteReasons)
        diagnostics.push({ code: 'incomplete_graph', side, reason });
    if (projected.missingDepKinds)
      diagnostics.push({ code: 'incomplete_graph', side, reason: 'missing_dep_kinds' });
  }

  const allVersions = new Map<string, Set<string>>();
  for (const [, metadata] of sides) {
    for (const id of metadata.workspace_members) {
      const item = metadata.packages.find((entry) => entry.id === id);
      if (!item) continue;
      const versions = allVersions.get(item.name) ?? new Set<string>();
      versions.add(item.version ?? '');
      allVersions.set(item.name, versions);
    }
  }
  for (const [crate, versions] of allVersions)
    if (versions.size > 1) diagnostics.push({ code: 'ambiguous_cross_version_identity', crate });

  const uniqueDiagnostics = [
    ...new Map(diagnostics.map((item) => [JSON.stringify(item), item])).values(),
  ].sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('side' in a ? a.side : '', 'side' in b ? b.side : '') ||
      compare('crate' in a ? a.crate : '', 'crate' in b ? b.crate : '') ||
      compare('reason' in a ? a.reason : '', 'reason' in b ? b.reason : ''),
  );
  if (uniqueDiagnostics.length > 0)
    return {
      adapterVersion: CARGO_DEFAULT_MEMBER_REACHABILITY_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'inconclusive',
      diagnostics: uniqueDiagnostics,
      losses: [],
    };

  const baseGraph = graphs.get('base')!;
  const headGraph = graphs.get('head')!;
  const basePaths = shortestPaths(baseGraph.modules, roots.get('base')!);
  const headPaths = shortestPaths(headGraph.modules, roots.get('head')!);
  const headNames = new Set(headGraph.modules.map(({ module }) => module));
  const baseRootNames = new Set(roots.get('base')!);
  const headRootNames = new Set(roots.get('head')!);
  const losses: CargoDefaultMemberLoss[] = [];
  for (const [crate, priorPath] of basePaths) {
    if (!headNames.has(crate)) continue;
    if (baseRootNames.has(crate) && !headRootNames.has(crate) && headPaths.has(crate)) {
      losses.push({ crate, kind: 'removed_default_root_still_reached', priorPath });
      continue;
    }
    if (headPaths.has(crate)) continue;
    losses.push({
      crate,
      kind: 'surviving_crate_unreachable',
      priorPath,
    });
  }
  losses.sort((a, b) => compare(a.crate, b.crate));
  if (losses.length > PATH_LIMIT) return invalid();
  return {
    adapterVersion: CARGO_DEFAULT_MEMBER_REACHABILITY_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    diagnostics: [],
    losses,
  };
}
