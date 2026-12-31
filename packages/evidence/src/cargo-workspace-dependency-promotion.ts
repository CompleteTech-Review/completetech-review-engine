import {
  projectCargoWorkspaceGraph,
  type CargoMetadataDep,
  type CargoMetadataInput,
  type CargoMetadataNode,
  type CargoMetadataPackage,
} from './cargo-workspace-graph.js';

/**
 * Finds resolved Cargo packages that move from exclusively development paths to
 * reachable normal dependency paths of a retained workspace member across two
 * previously decoded Cargo metadata observations for matched target and feature
 * selections. Never invokes Cargo, reads the filesystem, infers package size
 * or actual build inclusion, or mutates input data.
 */
export const CARGO_WORKSPACE_DEPENDENCY_PROMOTION_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PACKAGE_ID_LIMIT = 1024;
const NAME_LIMIT = 512;
const VERSION_LIMIT = 128;
const TARGET_LIMIT = 256;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;
const DEP_KIND_LIMIT = 32;
const MAX_PROMOTIONS = 2000;
const MAX_BUILD_ONLY = 2000;
const MAX_PATH_DEPTH = 200;

const ALLOWED_SOURCES = new Set<string>(['tool', 'synthetic', 'model', 'unknown']);

export type CargoDependencyPromotionKind = 'normal' | 'dev' | 'build';
export type CargoDependencyPromotionSource = 'tool' | 'synthetic' | 'model' | 'unknown';

export interface CargoDependencyPromotionDepKindInfo {
  readonly kind?: CargoDependencyPromotionKind | null;
  readonly target?: string | null;
}

export interface CargoDependencyPromotionDep extends CargoMetadataDep {
  readonly dep_kinds?: readonly CargoDependencyPromotionDepKindInfo[] | null;
}

export interface CargoDependencyPromotionNode extends Omit<CargoMetadataNode, 'deps'> {
  readonly deps?: readonly CargoDependencyPromotionDep[];
}

export interface CargoDependencyPromotionPackage extends CargoMetadataPackage {
  readonly version?: string;
}

export interface CargoDependencyPromotionMetadata extends Omit<
  CargoMetadataInput,
  'packages' | 'resolve'
> {
  readonly packages: readonly CargoDependencyPromotionPackage[];
  readonly resolve?: { readonly nodes: readonly CargoDependencyPromotionNode[] } | null;
}

export interface CargoDependencyPromotionSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures?: boolean;
}

export interface CargoDependencyPromotionObservation {
  readonly source: CargoDependencyPromotionSource;
  readonly trusted: boolean;
  readonly selection: CargoDependencyPromotionSelection;
  readonly metadata: CargoDependencyPromotionMetadata;
}

export interface CargoWorkspaceDependencyPromotionInput {
  readonly base: CargoDependencyPromotionObservation;
  readonly head: CargoDependencyPromotionObservation;
  readonly expectedSelection?: CargoDependencyPromotionSelection;
}

export interface CargoDependencyPromotionPathStep {
  readonly fromPackageId: string;
  readonly toPackageId: string;
  readonly edgeName: string | null;
  readonly kind: CargoDependencyPromotionKind;
}

export interface CargoWorkspaceDependencyPromotionRecord {
  readonly memberId: string;
  readonly memberName: string;
  readonly packageId: string;
  readonly packageName: string;
  readonly packageVersion: string | null;
  readonly shortestNormalPathPackageIds: readonly string[];
  readonly shortestNormalPath: readonly CargoDependencyPromotionPathStep[];
  readonly earlierDevWitnessPackageIds: readonly string[];
  readonly earlierDevWitness: readonly CargoDependencyPromotionPathStep[];
}

export interface CargoDependencyPromotionBuildOnlyRecord {
  readonly side: 'base' | 'head';
  readonly memberId: string;
  readonly memberName: string;
  readonly packageId: string;
  readonly packageName: string;
  readonly packageVersion: string | null;
  readonly shortestBuildPathPackageIds: readonly string[];
  readonly shortestBuildPath: readonly CargoDependencyPromotionPathStep[];
}

export type CargoDependencyPromotionDiagnosticCode =
  | 'non_tool_observation'
  | 'untrusted_observation'
  | 'selection_mismatch'
  | 'resolve_absent'
  | 'missing_member_node'
  | 'unresolved_package_ref'
  | 'missing_dep_kinds'
  | 'result_limit_exceeded';

export interface CargoDependencyPromotionDiagnostic {
  readonly code: CargoDependencyPromotionDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly field?: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures';
  readonly packageId?: string;
}

export interface CargoWorkspaceDependencyPromotionResult {
  readonly adapterVersion: typeof CARGO_WORKSPACE_DEPENDENCY_PROMOTION_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly retainedMemberIds: readonly string[];
  readonly diagnostics: readonly CargoDependencyPromotionDiagnostic[];
  readonly promotions: readonly CargoWorkspaceDependencyPromotionRecord[];
  readonly buildOnly: readonly CargoDependencyPromotionBuildOnlyRecord[];
}

interface NormalizedSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

interface PackageMeta {
  readonly id: string;
  readonly name: string;
  readonly version: string | null;
}

interface AdjEdge {
  readonly toPackageId: string;
  readonly edgeName: string | null;
  readonly kind: CargoDependencyPromotionKind;
}

interface ParsedObservation {
  readonly selection: NormalizedSelection;
  readonly packages: Map<string, PackageMeta>;
  readonly memberIds: readonly string[];
  readonly normalAdj: Map<string, readonly AdjEdge[]>;
  readonly normalOrDevAdj: Map<string, readonly AdjEdge[]>;
  readonly normalOrBuildAdj: Map<string, readonly AdjEdge[]>;
  readonly complete: boolean;
}

interface PathInfo {
  readonly packageIds: readonly string[];
  readonly steps: readonly CargoDependencyPromotionPathStep[];
}

const invalid = (): never => {
  throw new Error('invalid cargo workspace dependency promotion input');
};

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const kindOrder = (kind: CargoDependencyPromotionKind): number =>
  kind === 'normal' ? 0 : kind === 'dev' ? 1 : 2;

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

  const uniqueFeatures = new Set<string>();
  for (const feature of features) {
    if (!validBoundedString(feature, FEATURE_NAME_LIMIT)) return invalid();
    uniqueFeatures.add(feature);
  }

  return {
    target,
    features: [...uniqueFeatures].sort(compareCodeUnits),
    noDefaultFeatures,
    allFeatures: allFeatures ?? false,
  };
}

function compareSelections(
  a: NormalizedSelection,
  b: NormalizedSelection,
  diagnostics: CargoDependencyPromotionDiagnostic[],
  side?: 'base' | 'head',
): void {
  const push = (field: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures'): void => {
    diagnostics.push(
      side === undefined
        ? { code: 'selection_mismatch', field }
        : { code: 'selection_mismatch', side, field },
    );
  };

  if (a.target !== b.target) push('target');
  if (
    a.features.length !== b.features.length ||
    a.features.some((feature, index) => feature !== b.features[index])
  ) {
    push('features');
  }
  if (a.noDefaultFeatures !== b.noDefaultFeatures) push('noDefaultFeatures');
  if (a.allFeatures !== b.allFeatures) push('allFeatures');
}

function sortEdges(edges: Iterable<AdjEdge>): readonly AdjEdge[] {
  return [...edges].sort(
    (a, b) =>
      compareCodeUnits(a.toPackageId, b.toPackageId) ||
      compareCodeUnits(a.edgeName ?? '', b.edgeName ?? '') ||
      kindOrder(a.kind) - kindOrder(b.kind),
  );
}

function choosePreferredEdge(existing: AdjEdge | undefined, candidate: AdjEdge): AdjEdge {
  if (existing === undefined) return candidate;
  const orderDiff = kindOrder(candidate.kind) - kindOrder(existing.kind);
  if (orderDiff < 0) return candidate;
  if (orderDiff > 0) return existing;
  return compareCodeUnits(candidate.edgeName ?? '', existing.edgeName ?? '') < 0
    ? candidate
    : existing;
}

function parseDepKind(value: unknown): CargoDependencyPromotionKind | 'missing' {
  if (value === undefined) return 'missing';
  if (value === null || value === 'normal') return 'normal';
  if (value === 'dev' || value === 'build') return value;
  return invalid();
}

function parseObservation(
  side: 'base' | 'head',
  raw: unknown,
  diagnostics: CargoDependencyPromotionDiagnostic[],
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

  const rawPackages = metadata['packages'];
  const rawMembers = metadata['workspace_members'];
  if (
    !isDenseArray(rawPackages) ||
    rawPackages.length > PACKAGE_LIMIT ||
    !isDenseArray(rawMembers) ||
    rawMembers.length > PACKAGE_LIMIT
  ) {
    return invalid();
  }

  const packages = new Map<string, PackageMeta>();
  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    const version = entry['version'];
    if (
      !validBoundedString(id, PACKAGE_ID_LIMIT) ||
      !validBoundedString(name, NAME_LIMIT) ||
      (version !== undefined && !validBoundedString(version, VERSION_LIMIT)) ||
      packages.has(id)
    ) {
      return invalid();
    }
    packages.set(id, { id, name, version: version ?? null });
  }

  const memberSet = new Set<string>();
  for (const id of rawMembers) {
    if (!validBoundedString(id, PACKAGE_ID_LIMIT) || memberSet.has(id)) return invalid();
    memberSet.add(id);
  }
  const memberIds = [...memberSet].sort(compareCodeUnits);

  const projectedGraph = projectCargoWorkspaceGraph(metadata as unknown as CargoMetadataInput);
  let complete = projectedGraph.complete;
  for (const reason of projectedGraph.incompleteReasons) {
    diagnostics.push({ code: reason, side });
  }

  const normalAdj = new Map<string, readonly AdjEdge[]>();
  const normalOrDevAdj = new Map<string, readonly AdjEdge[]>();
  const normalOrBuildAdj = new Map<string, readonly AdjEdge[]>();

  const rawResolve = metadata['resolve'];
  if (rawResolve !== undefined && rawResolve !== null) {
    if (!isRecord(rawResolve)) return invalid();
    const rawNodes = rawResolve['nodes'];
    if (!isDenseArray(rawNodes) || rawNodes.length > PACKAGE_LIMIT) return invalid();

    let edgeCount = 0;
    const seenNodeIds = new Set<string>();

    for (const node of rawNodes) {
      if (!isRecord(node)) return invalid();
      const nodeId = node['id'];
      if (!validBoundedString(nodeId, PACKAGE_ID_LIMIT) || seenNodeIds.has(nodeId)) {
        return invalid();
      }
      seenNodeIds.add(nodeId);

      const rawNodeDeps = node['deps'];
      if (rawNodeDeps === undefined) {
        if (node['dependencies'] !== undefined) {
          if (!isDenseArray(node['dependencies'])) return invalid();
          edgeCount += node['dependencies'].length;
          if (edgeCount > EDGE_LIMIT) return invalid();
          for (const depId of node['dependencies']) {
            if (!validBoundedString(depId, PACKAGE_ID_LIMIT)) return invalid();
          }
          complete = false;
          diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
          continue;
        }
        return invalid();
      }

      if (!isDenseArray(rawNodeDeps)) return invalid();

      const normalEdges = new Map<string, AdjEdge>();
      const normalOrDevEdges = new Map<string, AdjEdge>();
      const normalOrBuildEdges = new Map<string, AdjEdge>();

      for (const dep of rawNodeDeps) {
        if (!isRecord(dep)) return invalid();
        const pkg = dep['pkg'];
        const depName = dep['name'];
        if (
          !validBoundedString(pkg, PACKAGE_ID_LIMIT) ||
          (depName !== undefined && !validBoundedString(depName, NAME_LIMIT))
        ) {
          return invalid();
        }
        const edgeName = depName ?? null;
        const depKinds = dep['dep_kinds'];

        if (depKinds === undefined || depKinds === null) {
          edgeCount += 1;
          if (edgeCount > EDGE_LIMIT) return invalid();
          complete = false;
          diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
          continue;
        }
        if (!isDenseArray(depKinds) || depKinds.length > DEP_KIND_LIMIT) return invalid();
        if (depKinds.length === 0) {
          complete = false;
          diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
          continue;
        }

        const kindSet = new Set<CargoDependencyPromotionKind>();
        let missingKind = false;
        for (const kindEntry of depKinds) {
          if (!isRecord(kindEntry)) return invalid();
          const parsedKind = parseDepKind(kindEntry['kind']);
          const rawTarget = kindEntry['target'];
          if (
            rawTarget !== undefined &&
            rawTarget !== null &&
            !validBoundedString(rawTarget, TARGET_LIMIT)
          ) {
            return invalid();
          }
          edgeCount += 1;
          if (edgeCount > EDGE_LIMIT) return invalid();
          if (parsedKind === 'missing') {
            missingKind = true;
          } else {
            kindSet.add(parsedKind);
          }
        }

        if (missingKind) {
          complete = false;
          diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
        }

        if (kindSet.has('normal')) {
          const edge: AdjEdge = { toPackageId: pkg, edgeName, kind: 'normal' };
          normalEdges.set(pkg, choosePreferredEdge(normalEdges.get(pkg), edge));
          normalOrDevEdges.set(pkg, choosePreferredEdge(normalOrDevEdges.get(pkg), edge));
          normalOrBuildEdges.set(pkg, choosePreferredEdge(normalOrBuildEdges.get(pkg), edge));
        } else {
          if (kindSet.has('dev')) {
            const edge: AdjEdge = { toPackageId: pkg, edgeName, kind: 'dev' };
            normalOrDevEdges.set(pkg, choosePreferredEdge(normalOrDevEdges.get(pkg), edge));
          }
          if (kindSet.has('build')) {
            const edge: AdjEdge = { toPackageId: pkg, edgeName, kind: 'build' };
            normalOrBuildEdges.set(pkg, choosePreferredEdge(normalOrBuildEdges.get(pkg), edge));
          }
        }
      }

      normalAdj.set(nodeId, sortEdges(normalEdges.values()));
      normalOrDevAdj.set(nodeId, sortEdges(normalOrDevEdges.values()));
      normalOrBuildAdj.set(nodeId, sortEdges(normalOrBuildEdges.values()));
    }
  }

  return {
    selection,
    packages,
    memberIds,
    normalAdj,
    normalOrDevAdj,
    normalOrBuildAdj,
    complete,
  };
}

function shortestPaths(
  adjacency: Map<string, readonly AdjEdge[]>,
  rootId: string,
): Map<string, PathInfo> {
  const paths = new Map<string, PathInfo>();
  paths.set(rootId, { packageIds: [rootId], steps: [] });
  const queue: string[] = [rootId];

  for (let index = 0; index < queue.length; index++) {
    const fromId = queue[index]!;
    const current = paths.get(fromId)!;
    if (current.steps.length >= MAX_PATH_DEPTH) continue;

    for (const edge of adjacency.get(fromId) ?? []) {
      if (paths.has(edge.toPackageId)) continue;
      paths.set(edge.toPackageId, {
        packageIds: [...current.packageIds, edge.toPackageId],
        steps: [
          ...current.steps,
          {
            fromPackageId: fromId,
            toPackageId: edge.toPackageId,
            edgeName: edge.edgeName,
            kind: edge.kind,
          },
        ],
      });
      queue.push(edge.toPackageId);
    }
  }

  return paths;
}

function dedupeAndSortDiagnostics(
  diagnostics: readonly CargoDependencyPromotionDiagnostic[],
): readonly CargoDependencyPromotionDiagnostic[] {
  const unique = new Map<string, CargoDependencyPromotionDiagnostic>();
  for (const item of diagnostics) {
    const key = `${item.code}\0${item.side ?? ''}\0${item.field ?? ''}\0${item.packageId ?? ''}`;
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()].sort(
    (a, b) =>
      compareCodeUnits(a.code, b.code) ||
      compareCodeUnits(a.side ?? '', b.side ?? '') ||
      compareCodeUnits(a.field ?? '', b.field ?? '') ||
      compareCodeUnits(a.packageId ?? '', b.packageId ?? ''),
  );
}

function inconclusiveResult(
  retainedMemberIds: readonly string[],
  diagnostics: readonly CargoDependencyPromotionDiagnostic[],
): CargoWorkspaceDependencyPromotionResult {
  return {
    adapterVersion: CARGO_WORKSPACE_DEPENDENCY_PROMOTION_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: null,
    status: 'inconclusive',
    complete: false,
    retainedMemberIds,
    diagnostics: dedupeAndSortDiagnostics(diagnostics),
    promotions: [],
    buildOnly: [],
  };
}

export function detectCargoWorkspaceDependencyPromotions(
  input: CargoWorkspaceDependencyPromotionInput,
): CargoWorkspaceDependencyPromotionResult {
  if (!isRecord(input)) return invalid();

  const expectedSelectionRaw = input['expectedSelection'];
  const expectedSelection =
    expectedSelectionRaw === undefined ? undefined : normalizeSelection(expectedSelectionRaw);

  const diagnostics: CargoDependencyPromotionDiagnostic[] = [];
  const base = parseObservation('base', input['base'], diagnostics);
  const head = parseObservation('head', input['head'], diagnostics);

  compareSelections(base.selection, head.selection, diagnostics);
  if (expectedSelection !== undefined) {
    compareSelections(expectedSelection, base.selection, diagnostics, 'base');
    compareSelections(expectedSelection, head.selection, diagnostics, 'head');
  }

  const headMemberSet = new Set(head.memberIds);
  const retainedMemberIds = base.memberIds.filter(
    (id) => headMemberSet.has(id) && base.packages.has(id) && head.packages.has(id),
  );

  if (diagnostics.length > 0 || !base.complete || !head.complete) {
    return inconclusiveResult(retainedMemberIds, diagnostics);
  }

  const promotions: CargoWorkspaceDependencyPromotionRecord[] = [];
  const buildOnly: CargoDependencyPromotionBuildOnlyRecord[] = [];

  for (const memberId of retainedMemberIds) {
    const memberMeta = head.packages.get(memberId)!;
    const baseNormal = shortestPaths(base.normalAdj, memberId);
    const baseNormalOrDev = shortestPaths(base.normalOrDevAdj, memberId);
    const baseNormalOrBuild = shortestPaths(base.normalOrBuildAdj, memberId);

    const headNormal = shortestPaths(head.normalAdj, memberId);
    const headNormalOrDev = shortestPaths(head.normalOrDevAdj, memberId);
    const headNormalOrBuild = shortestPaths(head.normalOrBuildAdj, memberId);

    const candidateIds = [...headNormal.keys()].sort(compareCodeUnits);
    for (const packageId of candidateIds) {
      if (packageId === memberId) continue;
      if (baseNormal.has(packageId)) continue;
      const devWitness = baseNormalOrDev.get(packageId);
      if (devWitness === undefined) continue;

      const pkgMeta = head.packages.get(packageId) ?? base.packages.get(packageId);
      if (pkgMeta === undefined) continue;
      const normalPath = headNormal.get(packageId)!;

      promotions.push({
        memberId,
        memberName: memberMeta.name,
        packageId,
        packageName: pkgMeta.name,
        packageVersion: pkgMeta.version,
        shortestNormalPathPackageIds: normalPath.packageIds,
        shortestNormalPath: normalPath.steps,
        earlierDevWitnessPackageIds: devWitness.packageIds,
        earlierDevWitness: devWitness.steps,
      });

      if (promotions.length > MAX_PROMOTIONS) {
        return inconclusiveResult(retainedMemberIds, [
          { code: 'result_limit_exceeded', packageId: memberId },
        ]);
      }
    }

    const collectBuildOnly = (
      side: 'base' | 'head',
      normalPaths: Map<string, PathInfo>,
      normalOrDevPaths: Map<string, PathInfo>,
      normalOrBuildPaths: Map<string, PathInfo>,
      packages: Map<string, PackageMeta>,
    ): boolean => {
      for (const packageId of [...normalOrBuildPaths.keys()].sort(compareCodeUnits)) {
        if (packageId === memberId) continue;
        if (normalPaths.has(packageId) || normalOrDevPaths.has(packageId)) continue;
        const pkgMeta = packages.get(packageId);
        if (pkgMeta === undefined) continue;
        const buildPath = normalOrBuildPaths.get(packageId)!;
        buildOnly.push({
          side,
          memberId,
          memberName: memberMeta.name,
          packageId,
          packageName: pkgMeta.name,
          packageVersion: pkgMeta.version,
          shortestBuildPathPackageIds: buildPath.packageIds,
          shortestBuildPath: buildPath.steps,
        });
        if (buildOnly.length > MAX_BUILD_ONLY) return false;
      }
      return true;
    };

    if (
      !collectBuildOnly('base', baseNormal, baseNormalOrDev, baseNormalOrBuild, base.packages) ||
      !collectBuildOnly('head', headNormal, headNormalOrDev, headNormalOrBuild, head.packages)
    ) {
      return inconclusiveResult(retainedMemberIds, [
        { code: 'result_limit_exceeded', packageId: memberId },
      ]);
    }
  }

  promotions.sort(
    (a, b) =>
      compareCodeUnits(a.memberId, b.memberId) || compareCodeUnits(a.packageId, b.packageId),
  );
  buildOnly.sort(
    (a, b) =>
      compareCodeUnits(a.side, b.side) ||
      compareCodeUnits(a.memberId, b.memberId) ||
      compareCodeUnits(a.packageId, b.packageId),
  );

  return {
    adapterVersion: CARGO_WORKSPACE_DEPENDENCY_PROMOTION_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    retainedMemberIds,
    diagnostics: [],
    promotions,
    buildOnly,
  };
}
