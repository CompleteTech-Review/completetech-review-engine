/** Compares dependency kinds in caller-decoded Cargo metadata. This helper is offline and internal. */
export const CARGO_DEPENDENCY_KINDS_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const PACKAGE_ID_LIMIT = 1024;
const EDGE_LIMIT = 10000;
const DEP_KIND_LIMIT = 32;
const TARGET_LIMIT = 256;

export type CargoDependencyKind = 'normal' | 'dev' | 'build';
export interface CargoDependencyKindMetadata {
  readonly kind?: CargoDependencyKind | null;
  readonly target?: string | null;
}

interface CargoKindDep {
  readonly pkg: string;
  readonly name?: string;
  readonly dep_kinds?: readonly CargoDependencyKindMetadata[] | null;
}

interface CargoKindMetadata {
  readonly packages: readonly { readonly id: string; readonly name: string }[];
  readonly workspace_members: readonly string[];
  readonly resolve?: {
    readonly nodes: readonly {
      readonly id: string;
      readonly deps?: readonly CargoKindDep[];
    }[];
  } | null;
}

export interface CargoDependencyKindComparisonInput {
  readonly base: CargoKindMetadata;
  readonly head: CargoKindMetadata;
}

export interface CargoDependencyKindChange {
  readonly fromPackageId: string;
  readonly toPackageId: string;
  readonly target: string | null;
}

export interface CargoDependencyKindDiagnostic {
  readonly code:
    'resolve_absent' | 'missing_member_node' | 'unresolved_package_ref' | 'missing_dep_kinds';
  readonly side: 'base' | 'head';
  readonly packageId?: string;
}

export interface CargoDependencyKindComparisonResult {
  readonly adapterVersion: typeof CARGO_DEPENDENCY_KINDS_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly diagnostics: readonly CargoDependencyKindDiagnostic[];
  readonly changes: readonly CargoDependencyKindChange[];
}

interface EdgeKinds {
  readonly fromPackageId: string;
  readonly toPackageId: string;
  readonly target: string | null;
  readonly kinds: Set<CargoDependencyKind>;
}

const invalid = (): never => {
  throw new Error('invalid cargo dependency kind input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function dense(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(value, i)) return false;
  return true;
}

function packageId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PACKAGE_ID_LIMIT;
}

function parseKind(value: unknown): CargoDependencyKind {
  if (value === undefined || value === null || value === 'normal') return 'normal';
  if (value === 'dev' || value === 'build') return value;
  return invalid();
}

function parseTarget(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0 || value.length > TARGET_LIMIT)
    return invalid();
  return value;
}

function edgeKey(from: string, to: string, target: string | null): string {
  return JSON.stringify([from, to, target]);
}

function parseMetadata(
  side: 'base' | 'head',
  raw: unknown,
  diagnostics: CargoDependencyKindDiagnostic[],
): {
  readonly members: Set<string>;
  readonly edges: Map<string, EdgeKinds>;
  readonly complete: boolean;
} {
  if (!isRecord(raw)) return invalid();
  const packages = raw['packages'];
  const workspaceMembers = raw['workspace_members'];
  if (
    !dense(packages) ||
    packages.length > PACKAGE_LIMIT ||
    !dense(workspaceMembers) ||
    workspaceMembers.length > PACKAGE_LIMIT
  )
    return invalid();

  const packageIds = new Set<string>();
  for (const entry of packages) {
    if (
      !isRecord(entry) ||
      !packageId(entry['id']) ||
      typeof entry['name'] !== 'string' ||
      packageIds.has(entry['id'])
    )
      return invalid();
    packageIds.add(entry['id']);
  }

  const members = new Set<string>();
  let complete = true;
  for (const id of workspaceMembers) {
    if (!packageId(id) || members.has(id)) return invalid();
    members.add(id);
    if (!packageIds.has(id)) {
      complete = false;
      diagnostics.push({ code: 'unresolved_package_ref', side, packageId: id });
    }
  }

  const edges = new Map<string, EdgeKinds>();
  const resolve = raw['resolve'];
  if (resolve === undefined || resolve === null) {
    diagnostics.push({ code: 'resolve_absent', side });
    return { members, edges, complete: false };
  }
  if (!isRecord(resolve) || !dense(resolve['nodes']) || resolve['nodes'].length > PACKAGE_LIMIT)
    return invalid();

  const seenNodes = new Set<string>();
  let edgeCount = 0;
  for (const node of resolve['nodes']) {
    if (
      !isRecord(node) ||
      !packageId(node['id']) ||
      seenNodes.has(node['id']) ||
      !dense(node['deps'])
    )
      return invalid();
    const from = node['id'];
    seenNodes.add(from);
    if (!packageIds.has(from)) {
      complete = false;
      diagnostics.push({ code: 'unresolved_package_ref', side, packageId: from });
    }
    for (const dep of node['deps']) {
      if (
        !isRecord(dep) ||
        !packageId(dep['pkg']) ||
        (dep['name'] !== undefined && (typeof dep['name'] !== 'string' || dep['name'].length === 0))
      )
        return invalid();
      edgeCount++;
      if (edgeCount > EDGE_LIMIT) return invalid();
      const to = dep['pkg'];
      if (!packageIds.has(to)) {
        complete = false;
        diagnostics.push({ code: 'unresolved_package_ref', side, packageId: to });
      }
      const depKinds = dep['dep_kinds'];
      if (!dense(depKinds) || depKinds.length === 0) {
        complete = false;
        diagnostics.push({ code: 'missing_dep_kinds', side, packageId: from });
        continue;
      }
      if (depKinds.length > DEP_KIND_LIMIT) return invalid();
      for (const depKind of depKinds) {
        if (!isRecord(depKind)) return invalid();
        const kind = parseKind(depKind['kind']);
        const target = parseTarget(depKind['target']);
        const key = edgeKey(from, to, target);
        let edge = edges.get(key);
        if (edge === undefined) {
          edge = { fromPackageId: from, toPackageId: to, target, kinds: new Set() };
          edges.set(key, edge);
        }
        edge.kinds.add(kind);
      }
    }
  }

  for (const id of members) {
    if (!seenNodes.has(id)) {
      complete = false;
      diagnostics.push({ code: 'missing_member_node', side, packageId: id });
    }
  }
  return { members, edges, complete };
}

/** Finds retained workspace edges that changed from dev-only to normal at the same target. */
export function compareCargoDependencyKinds(
  input: CargoDependencyKindComparisonInput,
): CargoDependencyKindComparisonResult {
  if (!isRecord(input)) return invalid();
  const diagnostics: CargoDependencyKindDiagnostic[] = [];
  const base = parseMetadata('base', input['base'], diagnostics);
  const head = parseMetadata('head', input['head'], diagnostics);
  const complete = base.complete && head.complete;
  const uniqueDiagnostics = new Map<string, CargoDependencyKindDiagnostic>();
  for (const item of diagnostics) {
    uniqueDiagnostics.set(`${item.code}\0${item.side}\0${item.packageId ?? ''}`, item);
  }
  const orderedDiagnostics = [...uniqueDiagnostics.values()].sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare(a.side, b.side) ||
      compare(a.packageId ?? '', b.packageId ?? ''),
  );
  if (!complete) {
    return {
      adapterVersion: CARGO_DEPENDENCY_KINDS_VERSION,
      status: 'inconclusive',
      complete: false,
      diagnostics: orderedDiagnostics,
      changes: [],
    };
  }

  const changes: CargoDependencyKindChange[] = [];
  for (const [key, headEdge] of head.edges) {
    if (!headEdge.kinds.has('normal')) continue;
    if (!base.members.has(headEdge.fromPackageId) || !base.members.has(headEdge.toPackageId))
      continue;
    if (!head.members.has(headEdge.fromPackageId) || !head.members.has(headEdge.toPackageId))
      continue;
    const baseEdge = base.edges.get(key);
    if (baseEdge?.kinds.size === 1 && baseEdge.kinds.has('dev')) {
      changes.push({
        fromPackageId: headEdge.fromPackageId,
        toPackageId: headEdge.toPackageId,
        target: headEdge.target,
      });
    }
  }
  changes.sort(
    (a, b) =>
      compare(a.fromPackageId, b.fromPackageId) ||
      compare(a.toPackageId, b.toPackageId) ||
      compare(a.target ?? '', b.target ?? ''),
  );
  return {
    adapterVersion: CARGO_DEPENDENCY_KINDS_VERSION,
    status: 'compared',
    complete: true,
    diagnostics: [],
    changes,
  };
}
