import {
  projectCargoWorkspaceGraph,
  type CargoMetadataDep,
  type CargoMetadataInput,
  type CargoMetadataNode,
  type CargoMetadataPackage,
  type CargoWorkspaceGraphIncompleteReason,
} from './cargo-workspace-graph.js';
import type { ImportSourceLocation } from './import-cycle-source-locations.js';

export const CARGO_EXCLUSIVE_MEMBER_IMPACT_VERSION = '1.0.0';
const MAX_EDGE_VISITS = 2_000_000;
const MAX_IMPACT_ROOTS = 10_000;
const MAX_PATH_STEPS = 100_000;

interface Package extends CargoMetadataPackage {
  readonly source?: string | null;
}

interface Dependency extends CargoMetadataDep {
  readonly location?: ImportSourceLocation;
}

interface Node extends CargoMetadataNode {
  readonly deps?: readonly Dependency[];
}

export interface CargoExclusiveMemberMetadata extends CargoMetadataInput {
  readonly packages: readonly Package[];
  readonly resolve?: { readonly nodes: readonly Node[] } | null;
}

interface Step {
  readonly fromPackageId: string;
  readonly toPackageId: string;
  readonly edgeName: string | null;
  readonly location?: ImportSourceLocation;
}

interface Witness {
  readonly root: string;
  readonly path: readonly string[];
  readonly steps: readonly Step[];
}

export interface CargoExclusiveMemberImpact extends Omit<Package, 'id'> {
  readonly packageId: string;
  readonly kind: 'private_to_shared' | 'shared_expansion';
  readonly retainedRoots: readonly string[];
  readonly newRoots: readonly Witness[];
}

type Diagnostic =
  | {
      readonly code: CargoWorkspaceGraphIncompleteReason | 'missing_dependency_node';
      readonly side: 'base' | 'head';
    }
  | { readonly code: 'package_identity_changed'; readonly packageId: string }
  | { readonly code: 'traversal_limit_exceeded' | 'impact_limit_exceeded' };

export interface CargoExclusiveMemberImpactResult {
  readonly adapterVersion: typeof CARGO_EXCLUSIVE_MEMBER_IMPACT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly diagnostics: readonly Diagnostic[];
  readonly impacts: readonly CargoExclusiveMemberImpact[];
}

function invalid(): never {
  throw new Error('invalid cargo exclusive member impact input');
}

function bounded(value: unknown, limit: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= limit;
}

function coordinate(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000;
}

function location(value: ImportSourceLocation): ImportSourceLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const { file, line, column } = value;
  if (
    !bounded(file, 512) ||
    !/^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(file) ||
    file.split('/').some((part) => !part || part === '.' || part === '..') ||
    !coordinate(line) ||
    (column !== undefined && !coordinate(column))
  )
    return invalid();
  return column === undefined ? { file, line } : { file, line, column };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function compareSteps(a: Step, b: Step): number {
  return (
    compare(a.toPackageId, b.toPackageId) ||
    compare(a.edgeName ?? '', b.edgeName ?? '') ||
    compare(a.location?.file ?? '', b.location?.file ?? '') ||
    (a.location?.line ?? 0) - (b.location?.line ?? 0) ||
    (a.location?.column ?? 0) - (b.location?.column ?? 0)
  );
}

function outgoing(node: Node): Step[] {
  if (node.deps === undefined) {
    return node.dependencies!.map((toPackageId) => ({
      fromPackageId: node.id,
      toPackageId,
      edgeName: null,
    }));
  }
  return node.deps.map((dep) => {
    if (dep.name !== undefined && !bounded(dep.name, 512)) return invalid();
    return {
      fromPackageId: node.id,
      toPackageId: dep.pkg,
      edgeName: dep.name ?? null,
      ...(dep.location === undefined ? {} : { location: location(dep.location) }),
    };
  });
}

type Graph = Map<string, Step[]>;

function normalize(
  input: CargoExclusiveMemberMetadata,
  side: 'base' | 'head',
  diagnostics: Diagnostic[],
) {
  // Reject oversized arrays before the shared projection scans for sparse entries.
  if (
    input?.packages?.length > 1000 ||
    input?.workspace_members?.length > 1000 ||
    (input?.resolve?.nodes?.length ?? 0) > 1000
  )
    return invalid();
  if (Array.isArray(input?.resolve?.nodes)) {
    for (const node of input.resolve.nodes) {
      if ((node?.deps ?? node?.dependencies)?.length > 10_000) return invalid();
    }
  }
  let projection;
  try {
    projection = projectCargoWorkspaceGraph(input);
  } catch {
    return invalid();
  }
  const reasons = new Set<CargoWorkspaceGraphIncompleteReason | 'missing_dependency_node'>(
    projection.incompleteReasons,
  );
  const packages = new Map<string, Package>();
  for (const pkg of input.packages) {
    if (
      !bounded(pkg.name, 512) ||
      (pkg.version !== undefined && !bounded(pkg.version, 128)) ||
      (pkg.source !== undefined && pkg.source !== null && !bounded(pkg.source, 512))
    )
      return invalid();
    packages.set(pkg.id, pkg);
  }
  // The projection validates workspace membership but omits external edges.
  const graph: Graph = new Map();
  for (const node of input.resolve?.nodes ?? []) {
    if (!packages.has(node.id)) reasons.add('unresolved_package_ref');
    graph.set(node.id, outgoing(node).sort(compareSteps));
  }
  for (const edges of graph.values()) {
    for (const edge of edges) {
      if (packages.has(edge.toPackageId) && !graph.has(edge.toPackageId))
        reasons.add('missing_dependency_node');
    }
  }
  for (const code of [...reasons].sort()) diagnostics.push({ code, side });
  return { packages, graph };
}

type Parents = Map<string, Step | null>;

// Sorted breadth-first discovery chooses the first shortest package-ID sequence.
// Store one predecessor per package and materialize only reportable paths.
function traverse(graph: Graph, root: string, budget: { remaining: number }): Parents | null {
  const parents: Parents = new Map([[root, null]]);
  const queue = [root];
  for (let i = 0; i < queue.length; i++) {
    const edges = graph.get(queue[i]!)!;
    budget.remaining -= edges.length;
    if (budget.remaining < 0) return null;
    for (const step of edges) {
      if (parents.has(step.toPackageId)) continue;
      parents.set(step.toPackageId, step);
      queue.push(step.toPackageId);
    }
  }
  return parents;
}

function witness(root: string, target: string, parents: Parents): Witness {
  const steps: Step[] = [];
  const path = [target];
  for (let step = parents.get(target); step; step = parents.get(step.fromPackageId)) {
    steps.push(step);
    path.push(step.fromPackageId);
  }
  return { root, path: path.reverse(), steps: steps.reverse() };
}

const provenance = {
  adapterVersion: CARGO_EXCLUSIVE_MEMBER_IMPACT_VERSION,
  evidenceCeiling: 'static_tool',
} as const;

function inconclusive(diagnostics: Diagnostic[]): CargoExclusiveMemberImpactResult {
  return { ...provenance, complete: false, status: 'inconclusive', diagnostics, impacts: [] };
}

/** Compares resolved package reachability only. No Cargo invocation or feature evaluation. */
export function compareCargoExclusiveMemberImpact(input: {
  readonly base: CargoExclusiveMemberMetadata;
  readonly head: CargoExclusiveMemberMetadata;
}): CargoExclusiveMemberImpactResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const diagnostics: Diagnostic[] = [];
  const base = normalize(input.base, 'base', diagnostics);
  const head = normalize(input.head, 'head', diagnostics);
  const ids = [...head.packages.keys()].filter((id) => base.packages.has(id)).sort();
  for (const packageId of ids) {
    const before = base.packages.get(packageId)!;
    const after = head.packages.get(packageId)!;
    if (
      before.name !== after.name ||
      (before.version !== undefined &&
        after.version !== undefined &&
        before.version !== after.version) ||
      (before.source !== undefined && after.source !== undefined && before.source !== after.source)
    ) {
      diagnostics.push({ code: 'package_identity_changed', packageId });
    }
  }
  if (diagnostics.length) return inconclusive(diagnostics);

  const priorMembers = new Set(input.base.workspace_members);
  const roots = input.head.workspace_members.filter((id) => priorMembers.has(id)).sort();
  const budget = { remaining: MAX_EDGE_VISITS };
  const trees = [];
  for (const root of roots) {
    const before = traverse(base.graph, root, budget);
    const after = traverse(head.graph, root, budget);
    if (!before || !after) return inconclusive([{ code: 'traversal_limit_exceeded' }]);
    trees.push({ root, before, after });
  }

  const impacts: CargoExclusiveMemberImpact[] = [];
  let rootCount = 0;
  let stepCount = 0;
  for (const packageId of ids) {
    const retainedRoots: string[] = [];
    const gained = [];
    let lost = false;
    for (const tree of trees) {
      if (tree.root === packageId) continue;
      if (tree.before.has(packageId)) {
        if (!tree.after.has(packageId)) {
          lost = true;
          break;
        }
        retainedRoots.push(tree.root);
      } else if (tree.after.has(packageId)) gained.push(tree);
    }
    if (lost || !retainedRoots.length || !gained.length) continue;
    rootCount += retainedRoots.length + gained.length;
    if (rootCount > MAX_IMPACT_ROOTS) return inconclusive([{ code: 'impact_limit_exceeded' }]);
    const newRoots: Witness[] = [];
    for (const { root, after } of gained) {
      const route = witness(root, packageId, after);
      stepCount += route.steps.length;
      if (stepCount > MAX_PATH_STEPS) return inconclusive([{ code: 'impact_limit_exceeded' }]);
      newRoots.push(route);
    }
    const { name, version, source } = head.packages.get(packageId)!;
    impacts.push({
      packageId,
      name,
      ...(version === undefined ? {} : { version }),
      ...(source === undefined ? {} : { source }),
      kind: retainedRoots.length === 1 ? 'private_to_shared' : 'shared_expansion',
      retainedRoots,
      newRoots,
    });
  }
  return { ...provenance, status: 'compared', complete: true, diagnostics: [], impacts };
}
