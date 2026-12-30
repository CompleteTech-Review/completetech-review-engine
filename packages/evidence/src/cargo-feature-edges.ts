import type {
  CargoMetadataDep,
  CargoMetadataInput,
  CargoMetadataNode,
  CargoMetadataPackage,
} from './cargo-workspace-graph.js';

/**
 * Compares Cargo dependency edges across two previously decoded metadata
 * observations for matching targets and feature selections.
 * Never invokes Cargo, reads the filesystem, or mutates input data.
 */
export const CARGO_FEATURE_EDGES_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PACKAGE_ID_LIMIT = 1024;
const CANONICAL_ID_LIMIT = 256;
const CORRESPONDENCE_LIMIT = 2000;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;
const TARGET_LIMIT = 256;
const DECLARED_DEP_LIMIT = 1000;
const DEP_KIND_LIMIT = 32;

const ALLOWED_SOURCES = new Set<string>(['tool', 'synthetic', 'model', 'unknown']);

export type CargoDependencyKind = 'normal' | 'dev' | 'build';
export type CargoFeatureEdgeSource = 'tool' | 'synthetic' | 'model' | 'unknown';
export type CargoFeatureEdgeStatus =
  'newly_enabled_optional' | 'added' | 'present_in_both' | 'removed';

export interface CargoDeclaredDependency {
  readonly name: string;
  readonly rename?: string | null;
  readonly kind?: CargoDependencyKind | null;
  readonly optional?: boolean;
  readonly target?: string | null;
}

export interface CargoFeatureMetadataPackage extends CargoMetadataPackage {
  readonly dependencies?: readonly CargoDeclaredDependency[];
}

export interface CargoDepKindInfo {
  readonly kind?: CargoDependencyKind | null;
  readonly target?: string | null;
}

export interface CargoFeatureMetadataDep extends CargoMetadataDep {
  readonly dep_kinds?: readonly CargoDepKindInfo[];
  readonly optional?: boolean;
}

export interface CargoFeatureMetadataNode extends Omit<CargoMetadataNode, 'deps'> {
  readonly deps?: readonly CargoFeatureMetadataDep[];
  readonly features?: readonly string[];
}

export interface CargoFeatureMetadataInput extends Omit<
  CargoMetadataInput,
  'packages' | 'resolve'
> {
  readonly packages: readonly CargoFeatureMetadataPackage[];
  readonly resolve?: { readonly nodes: readonly CargoFeatureMetadataNode[] } | null;
}

export interface CargoFeatureSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures?: boolean;
}

export interface CargoFeatureEdgeObservation {
  readonly source: CargoFeatureEdgeSource;
  readonly trusted: boolean;
  readonly selection: CargoFeatureSelection;
  readonly metadata: CargoFeatureMetadataInput;
}

export interface CargoPackageCorrespondence {
  readonly canonicalId: string;
  readonly basePackageId?: string;
  readonly headPackageId?: string;
}

export interface CargoFeatureEdgeComparisonInput {
  readonly base: CargoFeatureEdgeObservation;
  readonly head: CargoFeatureEdgeObservation;
  readonly correspondence: readonly CargoPackageCorrespondence[];
}

export interface CargoFeatureEdgeRecord {
  readonly status: CargoFeatureEdgeStatus;
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly optional: boolean;
  readonly basePackageIds?: { readonly from: string; readonly to: string };
  readonly headPackageIds?: { readonly from: string; readonly to: string };
}

export type CargoFeatureEdgeDiagnosticCode =
  | 'non_tool_observation'
  | 'untrusted_observation'
  | 'selection_mismatch'
  | 'resolve_absent'
  | 'missing_member_node'
  | 'unresolved_package_ref'
  | 'missing_dep_kinds'
  | 'ambiguous_correspondence'
  | 'unmapped_package_ref';

export interface CargoFeatureEdgeDiagnostic {
  readonly code: CargoFeatureEdgeDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly canonicalId?: string;
  readonly packageId?: string;
  readonly field?: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures';
}

export interface CargoFeatureEdgeComparisonResult {
  readonly adapterVersion: typeof CARGO_FEATURE_EDGES_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly diagnostics: readonly CargoFeatureEdgeDiagnostic[];
  readonly edges: readonly CargoFeatureEdgeRecord[];
}

interface NormalizedSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

interface RawEdge {
  readonly fromPkgId: string;
  readonly toPkgId: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly optional: boolean;
}

interface CanonicalEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly optional: boolean;
  readonly fromPkgId: string;
  readonly toPkgId: string;
}

const invalid = (): never => {
  throw new Error('invalid cargo feature edge input');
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

function validBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function validPackageId(value: unknown): value is string {
  return validBoundedString(value, PACKAGE_ID_LIMIT);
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

function edgeKey(
  from: string,
  to: string,
  kind: CargoDependencyKind,
  target: string | null,
): string {
  return `${from}\0${to}\0${kind}\0${target ?? ''}`;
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
    features: [...featureSet].sort(compareNames),
    noDefaultFeatures,
    allFeatures: allFeatures ?? false,
  };
}

function compareSelections(
  base: NormalizedSelection,
  head: NormalizedSelection,
  diagnostics: CargoFeatureEdgeDiagnostic[],
): void {
  if (base.target !== head.target) {
    diagnostics.push({ code: 'selection_mismatch', field: 'target' });
  }
  if (
    base.features.length !== head.features.length ||
    base.features.some((feature, index) => feature !== head.features[index])
  ) {
    diagnostics.push({ code: 'selection_mismatch', field: 'features' });
  }
  if (base.noDefaultFeatures !== head.noDefaultFeatures) {
    diagnostics.push({ code: 'selection_mismatch', field: 'noDefaultFeatures' });
  }
  if (base.allFeatures !== head.allFeatures) {
    diagnostics.push({ code: 'selection_mismatch', field: 'allFeatures' });
  }
}

function parseCorrespondence(
  raw: unknown,
  diagnostics: CargoFeatureEdgeDiagnostic[],
): {
  readonly baseToCanonical: Map<string, string>;
  readonly headToCanonical: Map<string, string>;
} {
  if (!isDenseArray(raw) || raw.length > CORRESPONDENCE_LIMIT) return invalid();

  const baseToCanonical = new Map<string, string>();
  const headToCanonical = new Map<string, string>();
  const canonicalToBase = new Map<string, string>();
  const canonicalToHead = new Map<string, string>();

  const register = (
    side: 'base' | 'head',
    canonicalId: string,
    packageId: string,
    pkgToCanonical: Map<string, string>,
    canonicalToPkg: Map<string, string>,
  ): void => {
    const existingCanonical = pkgToCanonical.get(packageId);
    if (existingCanonical !== undefined && existingCanonical !== canonicalId) {
      diagnostics.push({ code: 'ambiguous_correspondence', side, packageId });
    } else {
      pkgToCanonical.set(packageId, canonicalId);
    }

    const existingPkg = canonicalToPkg.get(canonicalId);
    if (existingPkg !== undefined && existingPkg !== packageId) {
      diagnostics.push({ code: 'ambiguous_correspondence', side, canonicalId });
    } else {
      canonicalToPkg.set(canonicalId, packageId);
    }
  };

  for (const entry of raw) {
    if (!isRecord(entry)) return invalid();
    const canonicalId = entry['canonicalId'];
    const basePackageId = entry['basePackageId'];
    const headPackageId = entry['headPackageId'];

    if (!validBoundedString(canonicalId, CANONICAL_ID_LIMIT)) return invalid();
    if (basePackageId !== undefined && !validPackageId(basePackageId)) return invalid();
    if (headPackageId !== undefined && !validPackageId(headPackageId)) return invalid();
    if (basePackageId === undefined && headPackageId === undefined) return invalid();

    if (basePackageId !== undefined) {
      register('base', canonicalId, basePackageId, baseToCanonical, canonicalToBase);
    }
    if (headPackageId !== undefined) {
      register('head', canonicalId, headPackageId, headToCanonical, canonicalToHead);
    }
  }

  return { baseToCanonical, headToCanonical };
}

function parseObservation(
  side: 'base' | 'head',
  raw: unknown,
  diagnostics: CargoFeatureEdgeDiagnostic[],
): {
  readonly selection: NormalizedSelection;
  readonly complete: boolean;
  readonly rawEdges: readonly RawEdge[];
} {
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

  const packageIds = new Set<string>();
  const optionalDeclarations = new Map<string, Set<string>>();

  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    if (!validPackageId(id) || typeof name !== 'string' || packageIds.has(id)) return invalid();
    packageIds.add(id);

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
          !validBoundedString(depName, CANONICAL_ID_LIMIT) ||
          (rename !== undefined &&
            rename !== null &&
            !validBoundedString(rename, CANONICAL_ID_LIMIT)) ||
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

  let complete = true;
  const memberIds = new Set<string>();
  for (const id of rawMembers) {
    if (!validPackageId(id) || memberIds.has(id)) return invalid();
    memberIds.add(id);
    if (!packageIds.has(id)) {
      complete = false;
      diagnostics.push({ code: 'unresolved_package_ref', side, packageId: id });
    }
  }

  const rawResolve = metadata['resolve'];
  const rawEdges: RawEdge[] = [];

  if (rawResolve === undefined || rawResolve === null) {
    complete = false;
    diagnostics.push({ code: 'resolve_absent', side });
  } else {
    if (!isRecord(rawResolve)) return invalid();
    const rawNodes = rawResolve['nodes'];
    if (!isDenseArray(rawNodes) || rawNodes.length > PACKAGE_LIMIT) return invalid();

    const seenNodeIds = new Set<string>();
    let edgeCount = 0;

    for (const node of rawNodes) {
      if (!isRecord(node)) return invalid();
      const nodeId = node['id'];
      if (!validPackageId(nodeId) || seenNodeIds.has(nodeId)) return invalid();
      seenNodeIds.add(nodeId);

      const nodeOptional = optionalDeclarations.get(nodeId);
      const rawNodeDeps = node['deps'];

      if (rawNodeDeps === undefined) {
        if (node['dependencies'] !== undefined) {
          if (!isDenseArray(node['dependencies'])) return invalid();
          edgeCount += node['dependencies'].length;
          if (edgeCount > EDGE_LIMIT) return invalid();
          for (const depId of node['dependencies']) {
            if (!validPackageId(depId)) return invalid();
            if (!packageIds.has(depId)) {
              diagnostics.push({ code: 'unresolved_package_ref', side, packageId: depId });
            }
          }
          complete = false;
          diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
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
          !validPackageId(depPkg) ||
          (depName !== undefined && !validBoundedString(depName, CANONICAL_ID_LIMIT)) ||
          (depOptional !== undefined && typeof depOptional !== 'boolean')
        ) {
          return invalid();
        }
        if (!packageIds.has(depPkg)) {
          complete = false;
          diagnostics.push({ code: 'unresolved_package_ref', side, packageId: depPkg });
        }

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

        for (const kindEntry of depKinds) {
          if (!isRecord(kindEntry)) return invalid();
          const kind = parseDepKind(kindEntry['kind']);
          const target = parseTarget(kindEntry['target']);
          edgeCount += 1;
          if (edgeCount > EDGE_LIMIT) return invalid();

          const declaredOpt =
            typeof depName === 'string' && nodeOptional !== undefined
              ? nodeOptional.has(declaredKey(depName, kind, target))
              : false;

          rawEdges.push({
            fromPkgId: nodeId,
            toPkgId: depPkg,
            kind,
            target,
            optional: depOptional === true || declaredOpt,
          });
        }
      }
    }

    for (const memberId of memberIds) {
      if (!seenNodeIds.has(memberId)) {
        complete = false;
        diagnostics.push({ code: 'missing_member_node', side, packageId: memberId });
      }
    }
  }

  return { selection, complete, rawEdges };
}

function mapEdgesToCanonical(
  side: 'base' | 'head',
  rawEdges: readonly RawEdge[],
  pkgToCanonical: Map<string, string>,
  diagnostics: CargoFeatureEdgeDiagnostic[],
): Map<string, CanonicalEdge> {
  const mapped = new Map<string, CanonicalEdge>();

  for (const edge of rawEdges) {
    const from = pkgToCanonical.get(edge.fromPkgId);
    const to = pkgToCanonical.get(edge.toPkgId);
    if (from === undefined) {
      diagnostics.push({ code: 'unmapped_package_ref', side, packageId: edge.fromPkgId });
    }
    if (to === undefined) {
      diagnostics.push({ code: 'unmapped_package_ref', side, packageId: edge.toPkgId });
    }
    if (from === undefined || to === undefined) continue;

    const key = edgeKey(from, to, edge.kind, edge.target);
    const existing = mapped.get(key);
    if (existing) {
      mapped.set(key, {
        ...existing,
        optional: existing.optional || edge.optional,
      });
    } else {
      mapped.set(key, {
        from,
        to,
        kind: edge.kind,
        target: edge.target,
        optional: edge.optional,
        fromPkgId: edge.fromPkgId,
        toPkgId: edge.toPkgId,
      });
    }
  }

  return mapped;
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoFeatureEdgeDiagnostic[],
): readonly CargoFeatureEdgeDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoFeatureEdgeDiagnostic[] = [];

  for (const item of diagnostics) {
    const key = `${item.code}\0${item.side ?? ''}\0${item.field ?? ''}\0${item.canonicalId ?? ''}\0${item.packageId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  return unique.sort(
    (a, b) =>
      compareNames(a.code, b.code) ||
      compareNames(a.side ?? '', b.side ?? '') ||
      compareNames(a.field ?? '', b.field ?? '') ||
      compareNames(a.canonicalId ?? '', b.canonicalId ?? '') ||
      compareNames(a.packageId ?? '', b.packageId ?? ''),
  );
}

export function compareCargoFeatureEdges(
  input: CargoFeatureEdgeComparisonInput,
): CargoFeatureEdgeComparisonResult {
  if (!isRecord(input)) return invalid();

  const diagnostics: CargoFeatureEdgeDiagnostic[] = [];
  const base = parseObservation('base', input['base'], diagnostics);
  const head = parseObservation('head', input['head'], diagnostics);
  const correspondence = parseCorrespondence(input['correspondence'], diagnostics);

  compareSelections(base.selection, head.selection, diagnostics);

  const complete = base.complete && head.complete;

  const baseEdges = mapEdgesToCanonical(
    'base',
    base.rawEdges,
    correspondence.baseToCanonical,
    diagnostics,
  );
  const headEdges = mapEdgesToCanonical(
    'head',
    head.rawEdges,
    correspondence.headToCanonical,
    diagnostics,
  );

  const finalDiagnostics = sortAndDedupDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0) {
    return {
      adapterVersion: CARGO_FEATURE_EDGES_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete,
      diagnostics: finalDiagnostics,
      edges: [],
    };
  }

  const allKeys = new Set<string>([...baseEdges.keys(), ...headEdges.keys()]);
  const edges: CargoFeatureEdgeRecord[] = [];

  for (const key of allKeys) {
    const baseEdge = baseEdges.get(key);
    const headEdge = headEdges.get(key);

    if (baseEdge && headEdge) {
      edges.push({
        status: 'present_in_both',
        from: headEdge.from,
        to: headEdge.to,
        kind: headEdge.kind,
        target: headEdge.target,
        optional: baseEdge.optional || headEdge.optional,
        basePackageIds: { from: baseEdge.fromPkgId, to: baseEdge.toPkgId },
        headPackageIds: { from: headEdge.fromPkgId, to: headEdge.toPkgId },
      });
    } else if (headEdge) {
      edges.push({
        status: headEdge.optional ? 'newly_enabled_optional' : 'added',
        from: headEdge.from,
        to: headEdge.to,
        kind: headEdge.kind,
        target: headEdge.target,
        optional: headEdge.optional,
        headPackageIds: { from: headEdge.fromPkgId, to: headEdge.toPkgId },
      });
    } else if (baseEdge) {
      edges.push({
        status: 'removed',
        from: baseEdge.from,
        to: baseEdge.to,
        kind: baseEdge.kind,
        target: baseEdge.target,
        optional: baseEdge.optional,
        basePackageIds: { from: baseEdge.fromPkgId, to: baseEdge.toPkgId },
      });
    }
  }

  edges.sort(
    (a, b) =>
      compareNames(a.status, b.status) ||
      compareNames(a.from, b.from) ||
      compareNames(a.to, b.to) ||
      compareNames(a.kind, b.kind) ||
      compareNames(a.target ?? '', b.target ?? ''),
  );

  return {
    adapterVersion: CARGO_FEATURE_EDGES_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    diagnostics: [],
    edges,
  };
}
