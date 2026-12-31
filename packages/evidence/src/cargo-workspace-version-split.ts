import {
  projectCargoWorkspaceGraph,
  type CargoMetadataDep,
  type CargoMetadataInput,
  type CargoMetadataNode,
  type CargoMetadataPackage,
} from './cargo-workspace-graph.js';

/**
 * Compares decoded Cargo metadata observations for a single changed workspace
 * member to identify newly introduced version splits of the same dependency.
 * Structural evidence only: never invokes Cargo, reads the filesystem, or
 * judges semver compatibility.
 */
export const CARGO_WORKSPACE_VERSION_SPLIT_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PACKAGE_ID_LIMIT = 1024;
const NAME_LIMIT = 512;
const VERSION_LIMIT = 128;
const SOURCE_ID_LIMIT = 512;
const TARGET_LIMIT = 256;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;

const MAX_SPLITS = 200;
const MAX_VERSIONS_PER_SPLIT = 50;
const MAX_PACKAGE_IDS_PER_VERSION = 100;
const MAX_PATH_DEPTH = 200;

const ALLOWED_SOURCES = new Set<string>(['tool', 'synthetic', 'model', 'unknown']);

export type CargoVersionSplitSource = 'tool' | 'synthetic' | 'model' | 'unknown';

export interface CargoVersionSplitPackage extends CargoMetadataPackage {
  readonly version?: string;
  readonly source?: string | null;
}

export interface CargoVersionSplitDep extends CargoMetadataDep {
  readonly name?: string;
}

export interface CargoVersionSplitNode extends Omit<CargoMetadataNode, 'deps'> {
  readonly deps?: readonly CargoVersionSplitDep[];
}

export interface CargoVersionSplitMetadataInput extends Omit<
  CargoMetadataInput,
  'packages' | 'resolve'
> {
  readonly packages: readonly CargoVersionSplitPackage[];
  readonly resolve?: { readonly nodes: readonly CargoVersionSplitNode[] } | null;
}

export interface CargoVersionSplitSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures?: boolean;
}

export interface CargoVersionSplitObservation {
  readonly source: CargoVersionSplitSource;
  readonly trusted: boolean;
  readonly selection: CargoVersionSplitSelection;
  readonly metadata: CargoVersionSplitMetadataInput;
}

export interface CargoVersionSplitInput {
  readonly changedMemberId: string;
  readonly base: CargoVersionSplitObservation;
  readonly head: CargoVersionSplitObservation;
  readonly expectedSelection?: CargoVersionSplitSelection;
}

export interface CargoVersionSplitSourceAttribution {
  readonly base: { readonly source: CargoVersionSplitSource; readonly trusted: boolean };
  readonly head: { readonly source: CargoVersionSplitSource; readonly trusted: boolean };
}

export interface CargoVersionSplitPathStep {
  readonly fromPackageId: string;
  readonly toPackageId: string;
  readonly edgeName: string | null;
}

export interface CargoVersionSplitVersionEntry {
  readonly version: string;
  readonly packageIds: readonly string[];
  readonly shortestPathPackageIds: readonly string[];
  readonly shortestPath: readonly CargoVersionSplitPathStep[];
}

export interface CargoVersionSplitRecord {
  readonly name: string;
  readonly source: string | null;
  readonly baseVersions: readonly string[];
  readonly headVersions: readonly string[];
  readonly versions: readonly CargoVersionSplitVersionEntry[];
}

export type CargoVersionSplitDiagnosticCode =
  | 'non_tool_observation'
  | 'untrusted_observation'
  | 'selection_mismatch'
  | 'resolve_absent'
  | 'missing_member_node'
  | 'unresolved_package_ref'
  | 'unknown_changed_member'
  | 'member_identity_changed'
  | 'missing_package_version'
  | 'missing_package_source';

export interface CargoVersionSplitDiagnostic {
  readonly code: CargoVersionSplitDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly field?: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures';
  readonly packageId?: string;
}

export interface CargoVersionSplitResult {
  readonly adapterVersion: typeof CARGO_WORKSPACE_VERSION_SPLIT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly truncated: boolean;
  readonly preExistingSplitCount: number;
  readonly sourceAttribution: CargoVersionSplitSourceAttribution;
  readonly diagnostics: readonly CargoVersionSplitDiagnostic[];
  readonly splits: readonly CargoVersionSplitRecord[];
}

interface NormalizedSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

interface PackageRecord {
  readonly name: string;
  readonly version: string | undefined;
  readonly source: string | null | undefined;
}

interface AdjEdge {
  readonly toPackageId: string;
  readonly edgeName: string | null;
}

interface PathInfo {
  readonly steps: readonly CargoVersionSplitPathStep[];
  readonly packageIds: readonly string[];
  readonly depth: number;
}

interface ReachableGroup {
  readonly name: string;
  readonly source: string | null;
  readonly versions: Map<string, string[]>;
}

interface ParsedObservation {
  readonly source: CargoVersionSplitSource;
  readonly trusted: boolean;
  readonly selection: NormalizedSelection;
  readonly complete: boolean;
  readonly memberName: string | undefined;
  readonly reachableGroups: Map<string, ReachableGroup>;
  readonly paths: Map<string, PathInfo>;
}

const invalid = (): never => {
  throw new Error('invalid cargo workspace version split input');
};

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function validBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function groupKey(name: string, source: string | null): string {
  return source === null ? `${name}\0\0` : `${name}\0\x01${source}`;
}

function normalizeSelection(raw: unknown): NormalizedSelection {
  if (!isRecord(raw)) return invalid();
  const target = raw['target'];
  const features = raw['features'];
  const noDefaultFeatures = raw['noDefaultFeatures'];
  const allFeatures = raw['allFeatures'];

  if (
    !validBoundedString(target, TARGET_LIMIT) ||
    !isDenseArray(features) ||
    features.length > FEATURE_LIMIT ||
    typeof noDefaultFeatures !== 'boolean' ||
    (allFeatures !== undefined && typeof allFeatures !== 'boolean')
  ) {
    return invalid();
  }

  const featureSet = new Set<string>();
  for (const entry of features) {
    if (!validBoundedString(entry, FEATURE_NAME_LIMIT)) return invalid();
    featureSet.add(entry);
  }

  return {
    target,
    features: [...featureSet].sort(compareCodeUnits),
    noDefaultFeatures,
    allFeatures: allFeatures ?? false,
  };
}

function compareSelections(
  left: NormalizedSelection,
  right: NormalizedSelection,
  diagnostics: CargoVersionSplitDiagnostic[],
  side?: 'base' | 'head',
): void {
  const push = (field: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures'): void => {
    diagnostics.push(
      side === undefined
        ? { code: 'selection_mismatch', field }
        : { code: 'selection_mismatch', side, field },
    );
  };

  if (left.target !== right.target) push('target');
  if (
    left.features.length !== right.features.length ||
    left.features.some((feature, index) => feature !== right.features[index])
  ) {
    push('features');
  }
  if (left.noDefaultFeatures !== right.noDefaultFeatures) push('noDefaultFeatures');
  if (left.allFeatures !== right.allFeatures) push('allFeatures');
}

function buildAdjacency(rawResolve: Record<string, unknown>): Map<string, readonly AdjEdge[]> {
  const rawNodes = rawResolve['nodes'];
  if (!isDenseArray(rawNodes) || rawNodes.length > PACKAGE_LIMIT) return invalid();

  const adjacency = new Map<string, readonly AdjEdge[]>();
  let edgeCount = 0;

  for (const node of rawNodes) {
    if (!isRecord(node)) return invalid();
    const nodeId = node['id'];
    if (!validBoundedString(nodeId, PACKAGE_ID_LIMIT) || adjacency.has(nodeId)) return invalid();

    const edgeMap = new Map<string, AdjEdge>();
    if (node['deps'] !== undefined) {
      if (!isDenseArray(node['deps'])) return invalid();
      edgeCount += node['deps'].length;
      if (edgeCount > EDGE_LIMIT) return invalid();
      for (const dep of node['deps']) {
        if (!isRecord(dep)) return invalid();
        const pkg = dep['pkg'];
        const depName = dep['name'];
        if (!validBoundedString(pkg, PACKAGE_ID_LIMIT)) return invalid();
        if (depName !== undefined && !validBoundedString(depName, NAME_LIMIT)) return invalid();
        const edgeName = depName ?? null;
        const key = `${pkg}\0${edgeName ?? ''}`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, { toPackageId: pkg, edgeName });
        }
      }
    } else if (node['dependencies'] !== undefined) {
      if (!isDenseArray(node['dependencies'])) return invalid();
      edgeCount += node['dependencies'].length;
      if (edgeCount > EDGE_LIMIT) return invalid();
      for (const pkg of node['dependencies']) {
        if (!validBoundedString(pkg, PACKAGE_ID_LIMIT)) return invalid();
        const key = `${pkg}\0`;
        if (!edgeMap.has(key)) {
          edgeMap.set(key, { toPackageId: pkg, edgeName: null });
        }
      }
    } else {
      return invalid();
    }

    const sortedEdges = [...edgeMap.values()].sort(
      (a, b) =>
        compareCodeUnits(a.toPackageId, b.toPackageId) ||
        compareCodeUnits(a.edgeName ?? '', b.edgeName ?? ''),
    );
    adjacency.set(nodeId, sortedEdges);
  }

  return adjacency;
}

function findShortestPaths(
  rootId: string,
  adjacency: Map<string, readonly AdjEdge[]>,
): Map<string, PathInfo> {
  const parents = new Map<
    string,
    { readonly parentId: string; readonly edgeName: string | null; readonly depth: number } | null
  >();
  parents.set(rootId, null);

  const queue: string[] = [rootId];
  let head = 0;

  while (head < queue.length) {
    const currentId = queue[head++]!;
    const currentEntry = parents.get(currentId);
    const currentDepth =
      currentEntry === null || currentEntry === undefined ? 0 : currentEntry.depth;
    const edges = adjacency.get(currentId);
    if (!edges) continue;

    for (const edge of edges) {
      if (parents.has(edge.toPackageId)) continue;
      parents.set(edge.toPackageId, {
        parentId: currentId,
        edgeName: edge.edgeName,
        depth: currentDepth + 1,
      });
      queue.push(edge.toPackageId);
    }
  }

  const paths = new Map<string, PathInfo>();
  for (const id of parents.keys()) {
    const steps: CargoVersionSplitPathStep[] = [];
    const packageIds: string[] = [id];
    let cursor = id;
    let entry = parents.get(cursor);
    while (entry !== null && entry !== undefined) {
      steps.push({
        fromPackageId: entry.parentId,
        toPackageId: cursor,
        edgeName: entry.edgeName,
      });
      packageIds.push(entry.parentId);
      cursor = entry.parentId;
      entry = parents.get(cursor);
    }
    steps.reverse();
    packageIds.reverse();
    paths.set(id, { steps, packageIds, depth: steps.length });
  }

  return paths;
}

function parseObservation(
  side: 'base' | 'head',
  raw: unknown,
  changedMemberId: string,
  diagnostics: CargoVersionSplitDiagnostic[],
): ParsedObservation {
  if (!isRecord(raw)) return invalid();
  const source = raw['source'];
  const trusted = raw['trusted'];
  if (typeof source !== 'string' || !ALLOWED_SOURCES.has(source) || typeof trusted !== 'boolean') {
    return invalid();
  }

  if (source !== 'tool') {
    diagnostics.push({ code: 'non_tool_observation', side });
  }
  if (!trusted) {
    diagnostics.push({ code: 'untrusted_observation', side });
  }

  const selection = normalizeSelection(raw['selection']);
  const metadata = raw['metadata'];
  if (!isRecord(metadata)) return invalid();

  let workspaceGraph;
  try {
    workspaceGraph = projectCargoWorkspaceGraph(metadata as unknown as CargoMetadataInput);
  } catch {
    return invalid();
  }

  for (const reason of workspaceGraph.incompleteReasons) {
    diagnostics.push({ code: reason, side });
  }

  const rawPackages = metadata['packages'];
  if (!isDenseArray(rawPackages) || rawPackages.length > PACKAGE_LIMIT) return invalid();
  const packages = new Map<string, PackageRecord>();
  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    const version = entry['version'];
    const pkgSource = entry['source'];
    if (
      !validBoundedString(id, PACKAGE_ID_LIMIT) ||
      !validBoundedString(name, NAME_LIMIT) ||
      packages.has(id)
    ) {
      return invalid();
    }
    if (version !== undefined && !validBoundedString(version, VERSION_LIMIT)) return invalid();
    if (
      pkgSource !== undefined &&
      pkgSource !== null &&
      !validBoundedString(pkgSource, SOURCE_ID_LIMIT)
    ) {
      return invalid();
    }
    packages.set(id, {
      name,
      version: version === undefined ? undefined : version,
      source: pkgSource === undefined ? undefined : pkgSource,
    });
  }

  const rawMembers = metadata['workspace_members'];
  if (!isDenseArray(rawMembers) || rawMembers.length > PACKAGE_LIMIT) return invalid();
  const memberIds = new Set<string>();
  for (const id of rawMembers) {
    if (!validBoundedString(id, PACKAGE_ID_LIMIT)) return invalid();
    memberIds.add(id);
  }

  const memberRecord = packages.get(changedMemberId);
  const memberKnown = memberIds.has(changedMemberId) && memberRecord !== undefined;
  let complete = workspaceGraph.complete;

  if (!memberKnown) {
    complete = false;
    diagnostics.push({ code: 'unknown_changed_member', side, packageId: changedMemberId });
  }

  const rawResolve = metadata['resolve'];
  let adjacency = new Map<string, readonly AdjEdge[]>();
  if (rawResolve !== undefined && rawResolve !== null) {
    if (!isRecord(rawResolve)) return invalid();
    adjacency = buildAdjacency(rawResolve);
  }

  const paths = memberKnown
    ? findShortestPaths(changedMemberId, adjacency)
    : new Map<string, PathInfo>();
  const reachableGroups = new Map<string, ReachableGroup>();

  for (const id of [...paths.keys()].sort(compareCodeUnits)) {
    const pkg = packages.get(id);
    if (!pkg) continue;
    if (pkg.version === undefined) {
      complete = false;
      diagnostics.push({ code: 'missing_package_version', side, packageId: id });
    }
    if (pkg.source === undefined) {
      complete = false;
      diagnostics.push({ code: 'missing_package_source', side, packageId: id });
    }
    if (pkg.version === undefined || pkg.source === undefined) continue;

    const key = groupKey(pkg.name, pkg.source);
    let group = reachableGroups.get(key);
    if (!group) {
      group = { name: pkg.name, source: pkg.source, versions: new Map() };
      reachableGroups.set(key, group);
    }
    let ids = group.versions.get(pkg.version);
    if (!ids) {
      ids = [];
      group.versions.set(pkg.version, ids);
    }
    ids.push(id);
  }

  return {
    source: source as CargoVersionSplitSource,
    trusted,
    selection,
    complete,
    memberName: memberKnown ? memberRecord.name : undefined,
    reachableGroups,
    paths,
  };
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoVersionSplitDiagnostic[],
): readonly CargoVersionSplitDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoVersionSplitDiagnostic[] = [];

  for (const item of diagnostics) {
    const key = `${item.code}\0${item.side ?? ''}\0${item.field ?? ''}\0${item.packageId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  return unique.sort(
    (a, b) =>
      compareCodeUnits(a.code, b.code) ||
      compareCodeUnits(a.side ?? '', b.side ?? '') ||
      compareCodeUnits(a.field ?? '', b.field ?? '') ||
      compareCodeUnits(a.packageId ?? '', b.packageId ?? ''),
  );
}

function selectBestPath(packageIds: readonly string[], paths: Map<string, PathInfo>): PathInfo {
  let best: PathInfo | undefined;
  let bestKey = '';

  for (const id of packageIds) {
    const candidate = paths.get(id);
    if (!candidate) continue;
    const candidateKey = candidate.packageIds.join('\0');
    if (
      best === undefined ||
      candidate.depth < best.depth ||
      (candidate.depth === best.depth && compareCodeUnits(candidateKey, bestKey) < 0)
    ) {
      best = candidate;
      bestKey = candidateKey;
    }
  }

  return best ?? { steps: [], packageIds: [], depth: 0 };
}

export function detectCargoWorkspaceVersionSplits(
  input: CargoVersionSplitInput,
): CargoVersionSplitResult {
  if (!isRecord(input)) return invalid();
  const changedMemberId = input['changedMemberId'];
  if (!validBoundedString(changedMemberId, PACKAGE_ID_LIMIT)) return invalid();

  const expectedSelectionRaw = input['expectedSelection'];
  const expectedSelection =
    expectedSelectionRaw === undefined ? undefined : normalizeSelection(expectedSelectionRaw);

  const diagnostics: CargoVersionSplitDiagnostic[] = [];
  const base = parseObservation('base', input['base'], changedMemberId, diagnostics);
  const head = parseObservation('head', input['head'], changedMemberId, diagnostics);

  compareSelections(base.selection, head.selection, diagnostics);
  if (expectedSelection !== undefined) {
    compareSelections(expectedSelection, base.selection, diagnostics, 'base');
    compareSelections(expectedSelection, head.selection, diagnostics, 'head');
  }

  let identityOk = true;
  if (base.memberName !== undefined && head.memberName !== undefined) {
    if (base.memberName !== head.memberName) {
      identityOk = false;
      diagnostics.push({ code: 'member_identity_changed', packageId: changedMemberId });
    }
  }

  const complete = base.complete && head.complete && identityOk;
  const sourceAttribution: CargoVersionSplitSourceAttribution = {
    base: { source: base.source, trusted: base.trusted },
    head: { source: head.source, trusted: head.trusted },
  };

  const finalDiagnostics = sortAndDedupDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0) {
    return {
      adapterVersion: CARGO_WORKSPACE_VERSION_SPLIT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete,
      truncated: false,
      preExistingSplitCount: 0,
      sourceAttribution,
      diagnostics: finalDiagnostics,
      splits: [],
    };
  }

  let preExistingSplitCount = 0;
  let truncated = false;
  const splits: CargoVersionSplitRecord[] = [];

  for (const [key, headGroup] of head.reachableGroups) {
    const headVersionKeys = [...headGroup.versions.keys()].sort(compareCodeUnits);
    if (headVersionKeys.length < 2) continue;

    const baseGroup = base.reachableGroups.get(key);
    const baseVersionKeys = baseGroup ? [...baseGroup.versions.keys()].sort(compareCodeUnits) : [];

    if (baseVersionKeys.length >= 2) {
      preExistingSplitCount += 1;
      continue;
    }

    const boundedVersionKeys =
      headVersionKeys.length > MAX_VERSIONS_PER_SPLIT
        ? headVersionKeys.slice(0, MAX_VERSIONS_PER_SPLIT)
        : headVersionKeys;
    if (headVersionKeys.length > MAX_VERSIONS_PER_SPLIT) truncated = true;

    const versions: CargoVersionSplitVersionEntry[] = boundedVersionKeys.map((version) => {
      const rawIds = headGroup.versions.get(version) ?? [];
      const sortedIds = [...new Set(rawIds)].sort(compareCodeUnits);
      const boundedIds =
        sortedIds.length > MAX_PACKAGE_IDS_PER_VERSION
          ? sortedIds.slice(0, MAX_PACKAGE_IDS_PER_VERSION)
          : sortedIds;
      if (sortedIds.length > MAX_PACKAGE_IDS_PER_VERSION) truncated = true;

      const bestPath = selectBestPath(sortedIds, head.paths);
      const pathTruncated = bestPath.steps.length > MAX_PATH_DEPTH;
      if (pathTruncated) truncated = true;

      const shortestPath = pathTruncated ? bestPath.steps.slice(0, MAX_PATH_DEPTH) : bestPath.steps;
      const shortestPathPackageIds = pathTruncated
        ? bestPath.packageIds.slice(0, MAX_PATH_DEPTH + 1)
        : bestPath.packageIds;

      return {
        version,
        packageIds: boundedIds,
        shortestPathPackageIds,
        shortestPath,
      };
    });

    splits.push({
      name: headGroup.name,
      source: headGroup.source,
      baseVersions: baseVersionKeys,
      headVersions: boundedVersionKeys,
      versions,
    });
  }

  splits.sort(
    (a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.source ?? '', b.source ?? ''),
  );

  if (splits.length > MAX_SPLITS) {
    truncated = true;
    splits.length = MAX_SPLITS;
  }

  return {
    adapterVersion: CARGO_WORKSPACE_VERSION_SPLIT_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    truncated,
    preExistingSplitCount,
    sourceAttribution,
    diagnostics: [],
    splits,
  };
}
