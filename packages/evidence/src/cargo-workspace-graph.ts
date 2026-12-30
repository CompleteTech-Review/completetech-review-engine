import type { ImportModule } from './import-cycle-delta.js';

/** Projects previously decoded Cargo metadata into an ImportModule graph; never invokes Cargo or reads the filesystem. */
export const CARGO_WORKSPACE_GRAPH_VERSION = '1.0.0';
const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PACKAGE_ID_LIMIT = 1024;
const MODULE_LABEL_LIMIT = 512;

export interface CargoMetadataPackage {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
}

export interface CargoMetadataDep {
  readonly pkg: string;
  readonly name?: string;
}

export interface CargoMetadataNode {
  readonly id: string;
  readonly deps?: readonly CargoMetadataDep[];
  readonly dependencies?: readonly string[];
}

export interface CargoMetadataResolve {
  readonly nodes: readonly CargoMetadataNode[];
}

export interface CargoMetadataInput {
  readonly packages: readonly CargoMetadataPackage[];
  readonly workspace_members: readonly string[];
  readonly resolve?: CargoMetadataResolve | null;
}

export type CargoWorkspaceGraphIncompleteReason =
  'resolve_absent' | 'missing_member_node' | 'unresolved_package_ref';

export interface CargoWorkspaceGraphResult {
  readonly adapterVersion: typeof CARGO_WORKSPACE_GRAPH_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly complete: boolean;
  readonly incompleteReasons: readonly CargoWorkspaceGraphIncompleteReason[];
  readonly modules: readonly ImportModule[];
}

const invalid = (): never => {
  throw new Error('invalid cargo metadata input');
};

const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) return false;
  }
  return true;
}

function validPackageId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PACKAGE_ID_LIMIT;
}

function validModuleLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MODULE_LABEL_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function extractNodeDeps(node: Record<string, unknown>): readonly string[] {
  if (node['deps'] !== undefined) {
    if (!isDenseArray(node['deps'])) return invalid();
    const depIds: string[] = [];
    for (const entry of node['deps']) {
      if (!isRecord(entry) || !validPackageId(entry['pkg'])) return invalid();
      depIds.push(entry['pkg']);
    }
    return depIds;
  }
  if (node['dependencies'] !== undefined) {
    if (!isDenseArray(node['dependencies'])) return invalid();
    const depIds: string[] = [];
    for (const entry of node['dependencies']) {
      if (!validPackageId(entry)) return invalid();
      depIds.push(entry);
    }
    return depIds;
  }
  return invalid();
}

export function projectCargoWorkspaceGraph(input: CargoMetadataInput): CargoWorkspaceGraphResult {
  if (!isRecord(input)) return invalid();

  const rawPackages = input['packages'];
  const rawMembers = input['workspace_members'];
  if (
    !isDenseArray(rawPackages) ||
    rawPackages.length > PACKAGE_LIMIT ||
    !isDenseArray(rawMembers) ||
    rawMembers.length > PACKAGE_LIMIT
  )
    return invalid();

  const packages = new Map<string, string>();
  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    if (!validPackageId(id) || typeof name !== 'string' || packages.has(id)) return invalid();
    packages.set(id, name);
  }

  const memberIds = new Set<string>();
  const memberLabels = new Map<string, string>();
  const seenLabels = new Set<string>();
  let unresolvedPackageRef = false;

  for (const id of rawMembers) {
    if (!validPackageId(id) || memberIds.has(id)) return invalid();
    memberIds.add(id);
    const label = packages.get(id);
    if (label === undefined) {
      unresolvedPackageRef = true;
      continue;
    }
    if (!validModuleLabel(label) || seenLabels.has(label)) return invalid();
    seenLabels.add(label);
    memberLabels.set(id, label);
  }

  let resolveAbsent = false;
  let missingMemberNode = false;
  const resolveNodes = new Map<string, readonly string[]>();

  const rawResolve = input['resolve'];
  if (rawResolve === undefined || rawResolve === null) {
    resolveAbsent = true;
  } else {
    if (!isRecord(rawResolve)) return invalid();
    const rawNodes = rawResolve['nodes'];
    if (!isDenseArray(rawNodes) || rawNodes.length > PACKAGE_LIMIT) return invalid();
    let edgeCount = 0;
    for (const entry of rawNodes) {
      if (!isRecord(entry)) return invalid();
      const id = entry['id'];
      if (!validPackageId(id) || resolveNodes.has(id)) return invalid();
      const depIds = extractNodeDeps(entry);
      edgeCount += depIds.length;
      if (edgeCount > EDGE_LIMIT) return invalid();
      for (const depId of depIds) {
        if (!packages.has(depId)) unresolvedPackageRef = true;
      }
      resolveNodes.set(id, depIds);
    }
  }

  const modules: ImportModule[] = [];
  for (const [id, label] of memberLabels) {
    const depIds = resolveNodes.get(id);
    if (depIds === undefined) {
      if (!resolveAbsent) missingMemberNode = true;
      modules.push({ module: label, imports: [] });
      continue;
    }
    const workspaceImports = new Set<string>();
    for (const depId of depIds) {
      const targetLabel = memberLabels.get(depId);
      if (targetLabel !== undefined) workspaceImports.add(targetLabel);
    }
    modules.push({ module: label, imports: [...workspaceImports].sort(compareNames) });
  }

  modules.sort((a, b) => compareNames(a.module, b.module));

  const incompleteReasons: CargoWorkspaceGraphIncompleteReason[] = [];
  if (resolveAbsent) incompleteReasons.push('resolve_absent');
  if (missingMemberNode) incompleteReasons.push('missing_member_node');
  if (unresolvedPackageRef) incompleteReasons.push('unresolved_package_ref');

  return {
    adapterVersion: CARGO_WORKSPACE_GRAPH_VERSION,
    evidenceCeiling: 'static_tool',
    complete: incompleteReasons.length === 0,
    incompleteReasons,
    modules,
  };
}
