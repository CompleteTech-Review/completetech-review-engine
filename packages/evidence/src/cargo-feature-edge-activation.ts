import { projectCargoWorkspaceGraph, type CargoMetadataInput } from './cargo-workspace-graph.js';
import type {
  CargoDependencyKind,
  CargoFeatureEdgeObservation,
  CargoFeatureEdgeSource,
  CargoFeatureSelection,
} from './cargo-feature-edges.js';

/**
 * Compares two caller-resolved Cargo feature profiles for the same workspace
 * revision to explain packages newly reachable from a supplied root.
 * Never invokes Cargo, evaluates cfg expressions, reads the filesystem,
 * claims a build executed, or mutates input data.
 */
export const CARGO_FEATURE_EDGE_ACTIVATION_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10_000;
const PACKAGE_ID_LIMIT = 1024;
const NAME_LIMIT = 512;
const VERSION_LIMIT = 128;
const TARGET_LIMIT = 256;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;
const DECLARED_DEP_LIMIT = 1000;
const DEP_KIND_LIMIT = 32;
const DEPENDENCY_KINDS_FILTER_LIMIT = 16;

const DEFAULT_MAX_NEWLY_REACHABLE = 200;
const MAX_NEWLY_REACHABLE_LIMIT = 1000;
const DEFAULT_MAX_PATH_EDGES = 32;
const MAX_PATH_EDGES_LIMIT = 256;

const ALLOWED_SOURCES = new Set<string>(['tool', 'synthetic', 'model', 'unknown']);
const ALLOWED_DEP_KINDS = new Set<string>(['normal', 'dev', 'build']);

export type CargoFeatureProfileSide = 'baseline' | 'activated';

export interface CargoFeatureProfileSelection extends CargoFeatureSelection {
  readonly dependencyKinds?: readonly CargoDependencyKind[];
}

export interface CargoFeatureProfileObservation extends Omit<
  CargoFeatureEdgeObservation,
  'selection'
> {
  readonly selection: CargoFeatureProfileSelection;
}

export interface CargoFeatureEdgeActivationInput {
  readonly rootPackageId: string;
  readonly baseline: CargoFeatureProfileObservation;
  readonly activated: CargoFeatureProfileObservation;
  readonly maxNewlyReachable?: number;
  readonly maxPathEdges?: number;
}

export type CargoFeatureProfileIncompleteReason =
  | 'resolve_absent'
  | 'missing_member_node'
  | 'unresolved_package_ref'
  | 'missing_dep_kinds'
  | 'missing_dependency_node'
  | 'unknown_root_package'
  | 'missing_root_node';

export interface CargoFeatureProfileCompleteness {
  readonly complete: boolean;
  readonly incompleteReasons: readonly CargoFeatureProfileIncompleteReason[];
}

export type CargoFeatureEdgeActivationDiagnosticCode =
  | CargoFeatureProfileIncompleteReason
  | 'non_tool_observation'
  | 'untrusted_observation'
  | 'target_mismatch'
  | 'dependency_kinds_mismatch'
  | 'workspace_revision_mismatch'
  | 'package_identity_mismatch';

export interface CargoFeatureEdgeActivationDiagnostic {
  readonly code: CargoFeatureEdgeActivationDiagnosticCode;
  readonly profile?: CargoFeatureProfileSide;
  readonly packageId?: string;
}

export type CargoFeatureFlagChange =
  | { readonly kind: 'feature_added'; readonly feature: string }
  | { readonly kind: 'feature_removed'; readonly feature: string }
  | {
      readonly kind: 'no_default_features';
      readonly baseline: boolean;
      readonly activated: boolean;
    }
  | {
      readonly kind: 'all_features';
      readonly baseline: boolean;
      readonly activated: boolean;
    };

export type CargoFeatureAttributionStatus =
  'none' | 'single_changed_flag' | 'ambiguous_multiple_flags';

export interface CargoFeatureNormalizedSelectionSummary {
  readonly target: string;
  readonly dependencyKinds: readonly CargoDependencyKind[];
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

export interface CargoFeatureProfileDiff {
  readonly target: string | null;
  readonly dependencyKinds: readonly CargoDependencyKind[] | null;
  readonly baseline: CargoFeatureNormalizedSelectionSummary;
  readonly activated: CargoFeatureNormalizedSelectionSummary;
  readonly addedFeatures: readonly string[];
  readonly removedFeatures: readonly string[];
  readonly changedFlags: readonly CargoFeatureFlagChange[];
  readonly attributionStatus: CargoFeatureAttributionStatus;
  readonly attributedFlag: CargoFeatureFlagChange | null;
}

export interface CargoFeatureActivationPathEdge {
  readonly fromPackageId: string;
  readonly fromName: string;
  readonly fromVersion: string | null;
  readonly toPackageId: string;
  readonly toName: string;
  readonly toVersion: string | null;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly dependencyName: string | null;
  readonly optional: boolean;
  readonly newlyActive: boolean;
  readonly isFirstNewlyActive: boolean;
}

export interface CargoFeatureNewlyReachablePackage {
  readonly packageId: string;
  readonly name: string;
  readonly version: string | null;
  readonly path: readonly CargoFeatureActivationPathEdge[];
  readonly pathLength: number;
  readonly pathTruncated: boolean;
  readonly firstNewlyActiveEdgeIndex: number;
  readonly firstNewlyActiveEdge: CargoFeatureActivationPathEdge;
}

export interface CargoFeatureEdgeActivationSourceAttribution {
  readonly baseline: { readonly source: CargoFeatureEdgeSource; readonly trusted: boolean };
  readonly activated: { readonly source: CargoFeatureEdgeSource; readonly trusted: boolean };
}

export interface CargoFeatureEdgeActivationResult {
  readonly adapterVersion: typeof CARGO_FEATURE_EDGE_ACTIVATION_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly rootPackageId: string;
  readonly maxNewlyReachable: number;
  readonly maxPathEdges: number;
  readonly truncated: boolean;
  readonly totalNewlyReachableCount: number;
  readonly sourceAttribution: CargoFeatureEdgeActivationSourceAttribution;
  readonly profiles: {
    readonly baseline: CargoFeatureProfileCompleteness;
    readonly activated: CargoFeatureProfileCompleteness;
  };
  readonly featureDiff: CargoFeatureProfileDiff;
  readonly diagnostics: readonly CargoFeatureEdgeActivationDiagnostic[];
  readonly newlyReachable: readonly CargoFeatureNewlyReachablePackage[];
}

interface PackageRecord {
  readonly id: string;
  readonly name: string;
  readonly version: string | null;
}

interface RawResolvedEdge {
  readonly fromPackageId: string;
  readonly toPackageId: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly dependencyName: string | null;
  readonly optional: boolean;
}

interface ActivatedAdjEdge extends RawResolvedEdge {
  readonly newlyActive: boolean;
}

interface ParsedProfile {
  readonly source: CargoFeatureEdgeSource;
  readonly trusted: boolean;
  readonly selection: CargoFeatureNormalizedSelectionSummary;
  readonly completeness: CargoFeatureProfileCompleteness;
  readonly packages: Map<string, PackageRecord>;
  readonly memberIds: Set<string>;
  readonly rawEdges: readonly RawResolvedEdge[];
}

const invalid = (): never => {
  throw new Error('invalid cargo feature edge activation input');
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

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function validBoundedString(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !hasControlChars(value)
  );
}

function parseBoundedPositiveInt(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    return invalid();
  }
  return value;
}

function normalizeDepName(name: string): string {
  return name.replace(/-/g, '_');
}

function parseDepKind(value: unknown): CargoDependencyKind {
  if (value === undefined || value === null || value === 'normal') return 'normal';
  if (value === 'dev' || value === 'build') return value;
  return invalid();
}

function parseTarget(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!validBoundedString(value, TARGET_LIMIT)) return invalid();
  return value;
}

function declaredKey(name: string, kind: CargoDependencyKind, target: string | null): string {
  return `${normalizeDepName(name)}\0${kind}\0${target ?? ''}`;
}

function edgeIdentityKey(
  fromPackageId: string,
  toPackageId: string,
  kind: CargoDependencyKind,
  target: string | null,
): string {
  return `${fromPackageId}\0${toPackageId}\0${kind}\0${target ?? ''}`;
}

function parseDependencyKindsFilter(raw: unknown): readonly CargoDependencyKind[] {
  if (raw === undefined) return ['normal'];
  if (!isDenseArray(raw) || raw.length === 0 || raw.length > DEPENDENCY_KINDS_FILTER_LIMIT) {
    return invalid();
  }
  const unique = new Set<CargoDependencyKind>();
  for (const entry of raw) {
    if (typeof entry !== 'string' || !ALLOWED_DEP_KINDS.has(entry)) return invalid();
    unique.add(entry as CargoDependencyKind);
  }
  return [...unique].sort(compareCodeUnits);
}

function normalizeSelection(raw: unknown): CargoFeatureNormalizedSelectionSummary {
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

  const dependencyKinds = parseDependencyKindsFilter(raw['dependencyKinds']);

  return {
    target,
    dependencyKinds,
    features: [...featureSet].sort(compareCodeUnits),
    noDefaultFeatures,
    allFeatures: allFeatures ?? false,
  };
}

function parseProfile(
  side: CargoFeatureProfileSide,
  raw: unknown,
  rootPackageId: string,
  diagnostics: CargoFeatureEdgeActivationDiagnostic[],
): ParsedProfile {
  if (!isRecord(raw)) return invalid();
  const source = raw['source'];
  const trusted = raw['trusted'];
  if (typeof source !== 'string' || !ALLOWED_SOURCES.has(source) || typeof trusted !== 'boolean') {
    return invalid();
  }

  if (source !== 'tool') {
    diagnostics.push({ code: 'non_tool_observation', profile: side });
  }
  if (!trusted) {
    diagnostics.push({ code: 'untrusted_observation', profile: side });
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

  const incompleteReasons = new Set<CargoFeatureProfileIncompleteReason>();
  const markIncomplete = (
    reason: CargoFeatureProfileIncompleteReason,
    packageId?: string,
  ): void => {
    incompleteReasons.add(reason);
    diagnostics.push(
      packageId === undefined
        ? { code: reason, profile: side }
        : { code: reason, profile: side, packageId },
    );
  };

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

  const packages = new Map<string, PackageRecord>();
  const optionalDeclarations = new Map<string, Set<string>>();

  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    const version = entry['version'];
    if (
      !validBoundedString(id, PACKAGE_ID_LIMIT) ||
      !validBoundedString(name, NAME_LIMIT) ||
      packages.has(id)
    ) {
      return invalid();
    }
    if (version !== undefined && !validBoundedString(version, VERSION_LIMIT)) {
      return invalid();
    }

    packages.set(id, { id, name, version: version ?? null });

    const declaredOptional = new Set<string>();
    const rawDeps = entry['dependencies'];
    if (rawDeps !== undefined) {
      if (!isDenseArray(rawDeps) || rawDeps.length > DECLARED_DEP_LIMIT) return invalid();
      for (const dep of rawDeps) {
        if (!isRecord(dep)) return invalid();
        const depName = dep['name'];
        const rename = dep['rename'];
        const optional = dep['optional'];
        if (
          !validBoundedString(depName, NAME_LIMIT) ||
          (rename !== undefined && rename !== null && !validBoundedString(rename, NAME_LIMIT)) ||
          (optional !== undefined && typeof optional !== 'boolean')
        ) {
          return invalid();
        }
        const kind = parseDepKind(dep['kind']);
        const target = parseTarget(dep['target']);
        if (optional === true) {
          const effectiveName = typeof rename === 'string' ? rename : depName;
          declaredOptional.add(declaredKey(effectiveName, kind, target));
        }
      }
    }
    optionalDeclarations.set(id, declaredOptional);
  }

  const memberIds = new Set<string>();
  for (const id of rawMembers) {
    if (!validBoundedString(id, PACKAGE_ID_LIMIT) || memberIds.has(id)) return invalid();
    memberIds.add(id);
    if (!packages.has(id)) {
      markIncomplete('unresolved_package_ref', id);
    }
  }

  const rootKnown = packages.has(rootPackageId);
  if (!rootKnown) {
    markIncomplete('unknown_root_package', rootPackageId);
  }

  const rawResolve = metadata['resolve'];
  const rawEdges: RawResolvedEdge[] = [];

  if (rawResolve === undefined || rawResolve === null) {
    markIncomplete('resolve_absent');
  } else {
    if (!isRecord(rawResolve)) return invalid();
    const rawNodes = rawResolve['nodes'];
    if (!isDenseArray(rawNodes) || rawNodes.length > PACKAGE_LIMIT) return invalid();

    const resolveNodeIds = new Set<string>();
    const referencedDepPackages: string[] = [];
    let edgeCount = 0;
    let rawDependenciesCount = 0;

    for (const node of rawNodes) {
      if (!isRecord(node)) return invalid();
      const nodeId = node['id'];
      if (!validBoundedString(nodeId, PACKAGE_ID_LIMIT) || resolveNodeIds.has(nodeId)) {
        return invalid();
      }
      resolveNodeIds.add(nodeId);

      if (!packages.has(nodeId)) {
        markIncomplete('unresolved_package_ref', nodeId);
      }

      const rawNodeFeatures = node['features'];
      if (rawNodeFeatures !== undefined) {
        if (!isDenseArray(rawNodeFeatures) || rawNodeFeatures.length > FEATURE_LIMIT) {
          return invalid();
        }
        for (const feature of rawNodeFeatures) {
          if (!validBoundedString(feature, FEATURE_NAME_LIMIT)) return invalid();
        }
      }

      const rawNodeDependencies = node['dependencies'];
      if (rawNodeDependencies !== undefined) {
        if (!isDenseArray(rawNodeDependencies)) return invalid();
        rawDependenciesCount += rawNodeDependencies.length;
        if (rawDependenciesCount > EDGE_LIMIT) return invalid();
        for (const depId of rawNodeDependencies) {
          if (!validBoundedString(depId, PACKAGE_ID_LIMIT)) return invalid();
        }
      }

      const nodeOptional = optionalDeclarations.get(nodeId);
      const rawNodeDeps = node['deps'];

      if (rawNodeDeps === undefined) {
        if (rawNodeDependencies !== undefined) {
          edgeCount += rawNodeDependencies.length;
          if (edgeCount > EDGE_LIMIT) return invalid();
          for (const depId of rawNodeDependencies) {
            const pkgId = depId as string;
            referencedDepPackages.push(pkgId);
            if (!packages.has(pkgId)) {
              markIncomplete('unresolved_package_ref', pkgId);
            }
          }
          markIncomplete('missing_dep_kinds', nodeId);
          continue;
        }
        return invalid();
      }

      if (!isDenseArray(rawNodeDeps)) return invalid();
      for (const dep of rawNodeDeps) {
        if (!isRecord(dep)) return invalid();
        const depPkg = dep['pkg'];
        const depName = dep['name'];
        const depOptional = dep['optional'];
        if (
          !validBoundedString(depPkg, PACKAGE_ID_LIMIT) ||
          (depName !== undefined && !validBoundedString(depName, NAME_LIMIT)) ||
          (depOptional !== undefined && typeof depOptional !== 'boolean')
        ) {
          return invalid();
        }

        referencedDepPackages.push(depPkg);
        if (!packages.has(depPkg)) {
          markIncomplete('unresolved_package_ref', depPkg);
        }

        const depKinds = dep['dep_kinds'];
        if (depKinds === undefined || depKinds === null) {
          edgeCount += 1;
          if (edgeCount > EDGE_LIMIT) return invalid();
          markIncomplete('missing_dep_kinds', nodeId);
          continue;
        }
        if (!isDenseArray(depKinds) || depKinds.length > DEP_KIND_LIMIT) return invalid();
        if (depKinds.length === 0) {
          edgeCount += 1;
          if (edgeCount > EDGE_LIMIT) return invalid();
          markIncomplete('missing_dep_kinds', nodeId);
          continue;
        }

        const lookupName = typeof depName === 'string' ? depName : packages.get(depPkg)?.name;

        for (const kindEntry of depKinds) {
          if (!isRecord(kindEntry)) return invalid();
          const kind = parseDepKind(kindEntry['kind']);
          const target = parseTarget(kindEntry['target']);
          edgeCount += 1;
          if (edgeCount > EDGE_LIMIT) return invalid();

          const declaredOpt =
            lookupName !== undefined && nodeOptional !== undefined
              ? nodeOptional.has(declaredKey(lookupName, kind, target))
              : false;

          rawEdges.push({
            fromPackageId: nodeId,
            toPackageId: depPkg,
            kind,
            target,
            dependencyName: depName ?? null,
            optional: depOptional === true || declaredOpt,
          });
        }
      }
    }

    for (const depPkg of referencedDepPackages) {
      if (!resolveNodeIds.has(depPkg)) {
        markIncomplete('missing_dependency_node', depPkg);
      }
    }

    for (const memberId of memberIds) {
      if (!resolveNodeIds.has(memberId)) {
        markIncomplete('missing_member_node', memberId);
      }
    }

    if (rootKnown && !resolveNodeIds.has(rootPackageId)) {
      markIncomplete('missing_root_node', rootPackageId);
    }
  }

  for (const reason of workspaceGraph.incompleteReasons) {
    if (!incompleteReasons.has(reason)) {
      markIncomplete(reason);
    }
  }

  return {
    source: source as CargoFeatureEdgeSource,
    trusted,
    selection,
    completeness: {
      complete: incompleteReasons.size === 0,
      incompleteReasons: [...incompleteReasons].sort(compareCodeUnits),
    },
    packages,
    memberIds,
    rawEdges,
  };
}

function buildFeatureDiff(
  baseline: CargoFeatureNormalizedSelectionSummary,
  activated: CargoFeatureNormalizedSelectionSummary,
  diagnostics: CargoFeatureEdgeActivationDiagnostic[],
): CargoFeatureProfileDiff {
  const targetsMatch = baseline.target === activated.target;
  if (!targetsMatch) {
    diagnostics.push({ code: 'target_mismatch' });
  }

  const kindsMatch =
    baseline.dependencyKinds.length === activated.dependencyKinds.length &&
    baseline.dependencyKinds.every((kind, index) => kind === activated.dependencyKinds[index]);
  if (!kindsMatch) {
    diagnostics.push({ code: 'dependency_kinds_mismatch' });
  }

  const baselineFeatureSet = new Set(baseline.features);
  const activatedFeatureSet = new Set(activated.features);

  const addedFeatures = activated.features
    .filter((feature) => !baselineFeatureSet.has(feature))
    .sort(compareCodeUnits);
  const removedFeatures = baseline.features
    .filter((feature) => !activatedFeatureSet.has(feature))
    .sort(compareCodeUnits);

  const changedFlags: CargoFeatureFlagChange[] = [];
  for (const feature of addedFeatures) {
    changedFlags.push({ kind: 'feature_added', feature });
  }
  for (const feature of removedFeatures) {
    changedFlags.push({ kind: 'feature_removed', feature });
  }
  if (baseline.noDefaultFeatures !== activated.noDefaultFeatures) {
    changedFlags.push({
      kind: 'no_default_features',
      baseline: baseline.noDefaultFeatures,
      activated: activated.noDefaultFeatures,
    });
  }
  if (baseline.allFeatures !== activated.allFeatures) {
    changedFlags.push({
      kind: 'all_features',
      baseline: baseline.allFeatures,
      activated: activated.allFeatures,
    });
  }

  let attributionStatus: CargoFeatureAttributionStatus;
  let attributedFlag: CargoFeatureFlagChange | null;
  if (changedFlags.length === 0) {
    attributionStatus = 'none';
    attributedFlag = null;
  } else if (changedFlags.length === 1) {
    attributionStatus = 'single_changed_flag';
    attributedFlag = changedFlags[0]!;
  } else {
    attributionStatus = 'ambiguous_multiple_flags';
    attributedFlag = null;
  }

  return {
    target: targetsMatch ? baseline.target : null,
    dependencyKinds: kindsMatch ? baseline.dependencyKinds : null,
    baseline,
    activated,
    addedFeatures,
    removedFeatures,
    changedFlags,
    attributionStatus,
    attributedFlag,
  };
}

function checkWorkspaceConsistency(
  baseline: ParsedProfile,
  activated: ParsedProfile,
  diagnostics: CargoFeatureEdgeActivationDiagnostic[],
): void {
  for (const memberId of baseline.memberIds) {
    if (!activated.memberIds.has(memberId)) {
      diagnostics.push({
        code: 'workspace_revision_mismatch',
        profile: 'baseline',
        packageId: memberId,
      });
    }
  }
  for (const memberId of activated.memberIds) {
    if (!baseline.memberIds.has(memberId)) {
      diagnostics.push({
        code: 'workspace_revision_mismatch',
        profile: 'activated',
        packageId: memberId,
      });
    }
  }

  for (const [packageId, basePkg] of baseline.packages) {
    const actPkg = activated.packages.get(packageId);
    if (actPkg === undefined) continue;
    if (basePkg.name !== actPkg.name || basePkg.version !== actPkg.version) {
      diagnostics.push({ code: 'package_identity_mismatch', packageId });
    }
  }
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoFeatureEdgeActivationDiagnostic[],
): readonly CargoFeatureEdgeActivationDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoFeatureEdgeActivationDiagnostic[] = [];

  for (const item of diagnostics) {
    const key = `${item.code}\0${item.profile ?? ''}\0${item.packageId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  return unique.sort(
    (a, b) =>
      compareCodeUnits(a.code, b.code) ||
      compareCodeUnits(a.profile ?? '', b.profile ?? '') ||
      compareCodeUnits(a.packageId ?? '', b.packageId ?? ''),
  );
}

function computeBaselineReachable(
  rootPackageId: string,
  edges: readonly RawResolvedEdge[],
  allowedKinds: ReadonlySet<CargoDependencyKind>,
): { readonly reachable: Set<string>; readonly activeEdgeKeys: Set<string> } {
  const activeEdgeKeys = new Set<string>();
  const adjacency = new Map<string, Set<string>>();

  for (const edge of edges) {
    if (!allowedKinds.has(edge.kind)) continue;
    activeEdgeKeys.add(
      edgeIdentityKey(edge.fromPackageId, edge.toPackageId, edge.kind, edge.target),
    );
    let neighbors = adjacency.get(edge.fromPackageId);
    if (!neighbors) {
      neighbors = new Set<string>();
      adjacency.set(edge.fromPackageId, neighbors);
    }
    neighbors.add(edge.toPackageId);
  }

  const reachable = new Set<string>([rootPackageId]);
  const queue: string[] = [rootPackageId];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]!;
    const neighbors = adjacency.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (reachable.has(next)) continue;
      reachable.add(next);
      queue.push(next);
    }
  }

  return { reachable, activeEdgeKeys };
}

function buildActivatedAdjacency(
  edges: readonly RawResolvedEdge[],
  allowedKinds: ReadonlySet<CargoDependencyKind>,
  baselineEdgeKeys: ReadonlySet<string>,
): Map<string, readonly ActivatedAdjEdge[]> {
  const deduped = new Map<string, Map<string, ActivatedAdjEdge>>();

  for (const edge of edges) {
    if (!allowedKinds.has(edge.kind)) continue;
    const newlyActive = !baselineEdgeKeys.has(
      edgeIdentityKey(edge.fromPackageId, edge.toPackageId, edge.kind, edge.target),
    );
    let byEdge = deduped.get(edge.fromPackageId);
    if (!byEdge) {
      byEdge = new Map<string, ActivatedAdjEdge>();
      deduped.set(edge.fromPackageId, byEdge);
    }
    const dedupKey = `${edge.toPackageId}\0${edge.kind}\0${edge.target ?? ''}\0${edge.dependencyName ?? ''}`;
    const existing = byEdge.get(dedupKey);
    if (existing) {
      byEdge.set(dedupKey, {
        ...existing,
        optional: existing.optional || edge.optional,
      });
    } else {
      byEdge.set(dedupKey, { ...edge, newlyActive });
    }
  }

  const adjacency = new Map<string, readonly ActivatedAdjEdge[]>();
  for (const [fromPackageId, edgeMap] of deduped) {
    const sorted = [...edgeMap.values()].sort(
      (a, b) =>
        compareCodeUnits(a.toPackageId, b.toPackageId) ||
        (a.newlyActive ? 1 : 0) - (b.newlyActive ? 1 : 0) ||
        compareCodeUnits(a.kind, b.kind) ||
        compareCodeUnits(a.target ?? '', b.target ?? '') ||
        compareCodeUnits(a.dependencyName ?? '', b.dependencyName ?? ''),
    );
    adjacency.set(fromPackageId, sorted);
  }

  return adjacency;
}

function findActivatedShortestPaths(
  rootPackageId: string,
  adjacency: Map<string, readonly ActivatedAdjEdge[]>,
): Map<string, ActivatedAdjEdge | null> {
  const incomingEdge = new Map<string, ActivatedAdjEdge | null>();
  incomingEdge.set(rootPackageId, null);

  const queue: string[] = [rootPackageId];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head]!;
    const outgoing = adjacency.get(current);
    if (!outgoing) continue;
    for (const edge of outgoing) {
      if (incomingEdge.has(edge.toPackageId)) continue;
      incomingEdge.set(edge.toPackageId, edge);
      queue.push(edge.toPackageId);
    }
  }

  return incomingEdge;
}

export function compareCargoFeatureEdgeActivation(
  input: CargoFeatureEdgeActivationInput,
): CargoFeatureEdgeActivationResult {
  if (!isRecord(input)) return invalid();

  const rootPackageId = input['rootPackageId'];
  if (!validBoundedString(rootPackageId, PACKAGE_ID_LIMIT)) return invalid();

  const maxNewlyReachable = parseBoundedPositiveInt(
    input['maxNewlyReachable'],
    DEFAULT_MAX_NEWLY_REACHABLE,
    MAX_NEWLY_REACHABLE_LIMIT,
  );
  const maxPathEdges = parseBoundedPositiveInt(
    input['maxPathEdges'],
    DEFAULT_MAX_PATH_EDGES,
    MAX_PATH_EDGES_LIMIT,
  );

  const diagnostics: CargoFeatureEdgeActivationDiagnostic[] = [];
  const baseline = parseProfile('baseline', input['baseline'], rootPackageId, diagnostics);
  const activated = parseProfile('activated', input['activated'], rootPackageId, diagnostics);

  const featureDiff = buildFeatureDiff(baseline.selection, activated.selection, diagnostics);
  checkWorkspaceConsistency(baseline, activated, diagnostics);

  const complete = baseline.completeness.complete && activated.completeness.complete;
  const sourceAttribution: CargoFeatureEdgeActivationSourceAttribution = {
    baseline: { source: baseline.source, trusted: baseline.trusted },
    activated: { source: activated.source, trusted: activated.trusted },
  };
  const profiles = {
    baseline: baseline.completeness,
    activated: activated.completeness,
  };

  const finalDiagnostics = sortAndDedupDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0 || featureDiff.dependencyKinds === null) {
    return {
      adapterVersion: CARGO_FEATURE_EDGE_ACTIVATION_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete,
      rootPackageId,
      maxNewlyReachable,
      maxPathEdges,
      truncated: false,
      totalNewlyReachableCount: 0,
      sourceAttribution,
      profiles,
      featureDiff,
      diagnostics: finalDiagnostics,
      newlyReachable: [],
    };
  }

  const allowedKinds = new Set<CargoDependencyKind>(featureDiff.dependencyKinds);
  const baselineGraph = computeBaselineReachable(rootPackageId, baseline.rawEdges, allowedKinds);
  const activatedAdjacency = buildActivatedAdjacency(
    activated.rawEdges,
    allowedKinds,
    baselineGraph.activeEdgeKeys,
  );
  const incomingEdges = findActivatedShortestPaths(rootPackageId, activatedAdjacency);

  const newlyReachableIds = [...incomingEdges.keys()]
    .filter((id) => !baselineGraph.reachable.has(id))
    .sort(compareCodeUnits);

  const totalNewlyReachableCount = newlyReachableIds.length;
  let truncated = totalNewlyReachableCount > maxNewlyReachable;
  const boundedIds = truncated ? newlyReachableIds.slice(0, maxNewlyReachable) : newlyReachableIds;

  const newlyReachable: CargoFeatureNewlyReachablePackage[] = [];

  for (const targetId of boundedIds) {
    const rawPath: ActivatedAdjEdge[] = [];
    let cursor = targetId;
    let edge = incomingEdges.get(cursor);
    while (edge !== null && edge !== undefined) {
      rawPath.push(edge);
      cursor = edge.fromPackageId;
      edge = incomingEdges.get(cursor);
    }
    rawPath.reverse();

    const firstNewlyActiveEdgeIndex = rawPath.findIndex((step) => step.newlyActive);
    const fullPath: CargoFeatureActivationPathEdge[] = rawPath.map((step, index) => {
      const fromPkg = activated.packages.get(step.fromPackageId)!;
      const toPkg = activated.packages.get(step.toPackageId)!;
      return {
        fromPackageId: step.fromPackageId,
        fromName: fromPkg.name,
        fromVersion: fromPkg.version,
        toPackageId: step.toPackageId,
        toName: toPkg.name,
        toVersion: toPkg.version,
        kind: step.kind,
        target: step.target,
        dependencyName: step.dependencyName,
        optional: step.optional,
        newlyActive: step.newlyActive,
        isFirstNewlyActive: index === firstNewlyActiveEdgeIndex,
      };
    });

    const targetPkg = activated.packages.get(targetId)!;
    const pathTruncated = fullPath.length > maxPathEdges;
    if (pathTruncated) truncated = true;

    newlyReachable.push({
      packageId: targetId,
      name: targetPkg.name,
      version: targetPkg.version,
      path: pathTruncated ? fullPath.slice(0, maxPathEdges) : fullPath,
      pathLength: fullPath.length,
      pathTruncated,
      firstNewlyActiveEdgeIndex,
      firstNewlyActiveEdge: fullPath[firstNewlyActiveEdgeIndex]!,
    });
  }

  return {
    adapterVersion: CARGO_FEATURE_EDGE_ACTIVATION_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    rootPackageId,
    maxNewlyReachable,
    maxPathEdges,
    truncated,
    totalNewlyReachableCount,
    sourceAttribution,
    profiles,
    featureDiff,
    diagnostics: [],
    newlyReachable,
  };
}
