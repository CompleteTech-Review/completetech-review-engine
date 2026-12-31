import type { CargoDependencyKind, CargoDepKindInfo } from './cargo-feature-edges.js';
import type {
  CargoMetadataDep,
  CargoMetadataInput,
  CargoMetadataNode,
} from './cargo-workspace-graph.js';

/**
 * Detects when a retained Cargo dependency alias resolves to a different
 * workspace package across two caller-decoded metadata snapshots.
 * Never invokes Cargo, accesses registries, reads the filesystem, or mutates input.
 */
export const CARGO_RENAMED_EDGE_TARGETS_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PACKAGE_ID_LIMIT = 1024;
const MEMBER_ID_LIMIT = 256;
const IDENTITY_LIMIT = 2000;
const ALIAS_LIMIT = 256;
const TARGET_LIMIT = 256;
const DEP_KIND_LIMIT = 32;

export interface CargoRenamedEdgeDep extends CargoMetadataDep {
  readonly dep_kinds?: readonly CargoDepKindInfo[] | null;
}

export interface CargoRenamedEdgeNode extends Omit<CargoMetadataNode, 'deps'> {
  readonly deps?: readonly CargoRenamedEdgeDep[];
}

export interface CargoRenamedEdgeMetadata extends Omit<CargoMetadataInput, 'resolve'> {
  readonly resolve?: { readonly nodes: readonly CargoRenamedEdgeNode[] } | null;
}

export interface CargoStableMemberIdentity {
  readonly memberId: string;
  readonly basePackageId?: string;
  readonly headPackageId?: string;
}

export interface CargoRenamedEdgeComparisonInput {
  readonly base: CargoRenamedEdgeMetadata;
  readonly head: CargoRenamedEdgeMetadata;
  readonly memberIdentities: readonly CargoStableMemberIdentity[];
}

export interface CargoRenamedEdgeRecord {
  readonly fromMemberId: string;
  readonly alias: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly oldTargetMemberId: string;
  readonly newTargetMemberId: string;
  readonly oldTargetPackageId: string;
  readonly newTargetPackageId: string;
}

export interface CargoAmbiguousEdgeRecord {
  readonly fromMemberId: string;
  readonly alias: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly baseTargets: readonly string[];
  readonly headTargets: readonly string[];
}

export type CargoRenamedEdgeDiagnosticCode =
  | 'resolve_absent'
  | 'missing_member_node'
  | 'unresolved_package_ref'
  | 'missing_dep_kinds'
  | 'missing_dep_alias'
  | 'unmapped_member'
  | 'ambiguous_member_identity'
  | 'ambiguous_edge_target';

export interface CargoRenamedEdgeDiagnostic {
  readonly code: CargoRenamedEdgeDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly packageId?: string;
  readonly memberId?: string;
  readonly alias?: string;
}

export interface CargoRenamedEdgeSummary {
  readonly renamedCount: number;
  readonly unchangedWorkspaceCount: number;
  readonly versionBumpedWorkspaceCount: number;
  readonly externalCount: number;
  readonly unmatchedBaseCount: number;
  readonly unmatchedHeadCount: number;
  readonly ambiguousCount: number;
}

export interface CargoRenamedEdgeComparisonResult {
  readonly adapterVersion: typeof CARGO_RENAMED_EDGE_TARGETS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly renamedEdges: readonly CargoRenamedEdgeRecord[];
  readonly ambiguousEdges: readonly CargoAmbiguousEdgeRecord[];
  readonly diagnostics: readonly CargoRenamedEdgeDiagnostic[];
  readonly summary: CargoRenamedEdgeSummary;
}

interface ResolvedTarget {
  readonly kind: 'workspace' | 'external' | 'unresolved';
  readonly memberId?: string;
  readonly packageId: string;
  readonly label: string;
}

interface EdgeBucket {
  readonly fromMemberId: string;
  readonly alias: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly targets: Map<string, ResolvedTarget>;
}

interface ParsedSnapshot {
  readonly complete: boolean;
  readonly packages: Set<string>;
  readonly memberIds: Set<string>;
  readonly resolveNodes: Map<string, readonly CargoRenamedEdgeDep[]>;
  readonly versions: Map<string, string>;
}

const invalid = (): never => {
  throw new Error('invalid cargo renamed edge input');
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

function normalizeAlias(name: string): string {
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

function edgeKey(
  fromMemberId: string,
  alias: string,
  kind: CargoDependencyKind,
  target: string | null,
): string {
  return `${fromMemberId}\0${alias}\0${kind}\0${target ?? ''}`;
}

function parseIdentities(
  raw: unknown,
  diagnostics: CargoRenamedEdgeDiagnostic[],
): {
  readonly basePkgToMember: Map<string, string>;
  readonly headPkgToMember: Map<string, string>;
  readonly ambiguousBasePkgs: Set<string>;
  readonly ambiguousHeadPkgs: Set<string>;
  readonly hasIdentityConflict: boolean;
} {
  if (!isDenseArray(raw) || raw.length > IDENTITY_LIMIT) return invalid();

  const basePkgToMember = new Map<string, string>();
  const headPkgToMember = new Map<string, string>();
  const memberToBasePkg = new Map<string, string>();
  const memberToHeadPkg = new Map<string, string>();
  const ambiguousBasePkgs = new Set<string>();
  const ambiguousHeadPkgs = new Set<string>();
  let hasIdentityConflict = false;

  const register = (
    side: 'base' | 'head',
    memberId: string,
    packageId: string,
    pkgToMember: Map<string, string>,
    memberToPkg: Map<string, string>,
    ambiguousPkgs: Set<string>,
  ): void => {
    const existingMember = pkgToMember.get(packageId);
    if (existingMember !== undefined && existingMember !== memberId) {
      hasIdentityConflict = true;
      ambiguousPkgs.add(packageId);
      diagnostics.push({ code: 'ambiguous_member_identity', side, packageId });
    } else {
      pkgToMember.set(packageId, memberId);
    }

    const existingPkg = memberToPkg.get(memberId);
    if (existingPkg !== undefined && existingPkg !== packageId) {
      hasIdentityConflict = true;
      ambiguousPkgs.add(existingPkg);
      ambiguousPkgs.add(packageId);
      diagnostics.push({ code: 'ambiguous_member_identity', side, memberId });
    } else {
      memberToPkg.set(memberId, packageId);
    }
  };

  for (const entry of raw) {
    if (!isRecord(entry)) return invalid();
    const memberId = entry['memberId'];
    const basePackageId = entry['basePackageId'];
    const headPackageId = entry['headPackageId'];

    if (!validBoundedString(memberId, MEMBER_ID_LIMIT)) return invalid();
    if (basePackageId !== undefined && !validBoundedString(basePackageId, PACKAGE_ID_LIMIT)) {
      return invalid();
    }
    if (headPackageId !== undefined && !validBoundedString(headPackageId, PACKAGE_ID_LIMIT)) {
      return invalid();
    }
    if (basePackageId === undefined && headPackageId === undefined) return invalid();

    if (basePackageId !== undefined) {
      register(
        'base',
        memberId,
        basePackageId,
        basePkgToMember,
        memberToBasePkg,
        ambiguousBasePkgs,
      );
    }
    if (headPackageId !== undefined) {
      register(
        'head',
        memberId,
        headPackageId,
        headPkgToMember,
        memberToHeadPkg,
        ambiguousHeadPkgs,
      );
    }
  }

  return {
    basePkgToMember,
    headPkgToMember,
    ambiguousBasePkgs,
    ambiguousHeadPkgs,
    hasIdentityConflict,
  };
}

function parseMetadata(
  side: 'base' | 'head',
  raw: unknown,
  diagnostics: CargoRenamedEdgeDiagnostic[],
): ParsedSnapshot {
  if (!isRecord(raw)) return invalid();

  const rawPackages = raw['packages'];
  const rawMembers = raw['workspace_members'];
  if (
    !isDenseArray(rawPackages) ||
    rawPackages.length > PACKAGE_LIMIT ||
    !isDenseArray(rawMembers) ||
    rawMembers.length > PACKAGE_LIMIT
  ) {
    return invalid();
  }

  const packages = new Set<string>();
  const versions = new Map<string, string>();
  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    if (!validBoundedString(id, PACKAGE_ID_LIMIT) || typeof name !== 'string' || packages.has(id)) {
      return invalid();
    }
    packages.add(id);
    const version = entry['version'];
    if (version !== undefined && !validBoundedString(version, PACKAGE_ID_LIMIT)) return invalid();
    if (typeof version === 'string') versions.set(id, version);
  }

  let complete = true;
  const memberIds = new Set<string>();
  for (const id of rawMembers) {
    if (!validBoundedString(id, PACKAGE_ID_LIMIT) || memberIds.has(id)) return invalid();
    memberIds.add(id);
    if (!packages.has(id)) {
      complete = false;
      diagnostics.push({ code: 'unresolved_package_ref', side, packageId: id });
    }
  }

  const resolveNodes = new Map<string, readonly CargoRenamedEdgeDep[]>();
  const rawResolve = raw['resolve'];

  if (rawResolve === undefined || rawResolve === null) {
    complete = false;
    diagnostics.push({ code: 'resolve_absent', side });
    return { complete, packages, memberIds, resolveNodes, versions };
  }

  if (!isRecord(rawResolve)) return invalid();
  const rawNodes = rawResolve['nodes'];
  if (!isDenseArray(rawNodes) || rawNodes.length > PACKAGE_LIMIT) return invalid();

  let edgeCount = 0;
  for (const node of rawNodes) {
    if (!isRecord(node)) return invalid();
    const nodeId = node['id'];
    if (!validBoundedString(nodeId, PACKAGE_ID_LIMIT) || resolveNodes.has(nodeId)) {
      return invalid();
    }

    const rawDeps = node['deps'];
    if (rawDeps === undefined) {
      if (node['dependencies'] !== undefined) {
        if (!isDenseArray(node['dependencies'])) return invalid();
        edgeCount += node['dependencies'].length;
        if (edgeCount > EDGE_LIMIT) return invalid();
        for (const depId of node['dependencies']) {
          if (!validBoundedString(depId, PACKAGE_ID_LIMIT)) return invalid();
          if (!packages.has(depId)) {
            diagnostics.push({ code: 'unresolved_package_ref', side, packageId: depId });
          }
        }
        complete = false;
        diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
        resolveNodes.set(nodeId, []);
        continue;
      }
      return invalid();
    }

    if (
      !Array.isArray(rawDeps) ||
      rawDeps.length > EDGE_LIMIT - edgeCount ||
      !isDenseArray(rawDeps)
    )
      return invalid();
    const parsedDeps: CargoRenamedEdgeDep[] = [];
    for (const dep of rawDeps) {
      if (!isRecord(dep)) return invalid();
      const depPkg = dep['pkg'];
      const depName = dep['name'];
      const depKinds = dep['dep_kinds'];
      if (!validBoundedString(depPkg, PACKAGE_ID_LIMIT)) return invalid();
      if (depName !== undefined && !validBoundedString(depName, ALIAS_LIMIT)) return invalid();
      if (depKinds !== undefined && depKinds !== null) {
        if (!isDenseArray(depKinds) || depKinds.length > DEP_KIND_LIMIT) return invalid();
        for (const kindEntry of depKinds) {
          if (!isRecord(kindEntry)) return invalid();
          parseDepKind(kindEntry['kind']);
          parseTarget(kindEntry['target']);
        }
      }
      edgeCount += Math.max(1, Array.isArray(depKinds) ? depKinds.length : 0);
      if (edgeCount > EDGE_LIMIT) return invalid();
      if (depName === undefined) {
        complete = false;
        diagnostics.push({ code: 'missing_dep_alias', side, packageId: nodeId });
      }
      if (depKinds === undefined || depKinds === null || depKinds.length === 0) {
        complete = false;
        diagnostics.push({ code: 'missing_dep_kinds', side, packageId: nodeId });
      }
      if (!packages.has(depPkg)) {
        complete = false;
        diagnostics.push({ code: 'unresolved_package_ref', side, packageId: depPkg });
      }
      parsedDeps.push({
        pkg: depPkg,
        ...(typeof depName === 'string' ? { name: depName } : {}),
        ...(depKinds === undefined
          ? {}
          : depKinds === null
            ? { dep_kinds: null }
            : {
                dep_kinds: depKinds.map((entry) => {
                  const record = entry as Record<string, unknown>;
                  return {
                    kind: parseDepKind(record['kind']),
                    target: parseTarget(record['target']),
                  };
                }),
              }),
      });
    }
    resolveNodes.set(nodeId, parsedDeps);
  }

  for (const memberId of memberIds) {
    if (!resolveNodes.has(memberId)) {
      complete = false;
      diagnostics.push({ code: 'missing_member_node', side, packageId: memberId });
    }
  }

  return { complete, packages, memberIds, resolveNodes, versions };
}

function collectEdges(
  side: 'base' | 'head',
  snapshot: ParsedSnapshot,
  pkgToMember: Map<string, string>,
  ambiguousPkgs: Set<string>,
  diagnostics: CargoRenamedEdgeDiagnostic[],
): { readonly complete: boolean; readonly buckets: Map<string, EdgeBucket> } {
  let complete = snapshot.complete;
  const buckets = new Map<string, EdgeBucket>();

  for (const memberPkgId of snapshot.memberIds) {
    const fromMemberId = pkgToMember.get(memberPkgId);
    if (fromMemberId === undefined || ambiguousPkgs.has(memberPkgId)) {
      if (fromMemberId === undefined) {
        complete = false;
        diagnostics.push({ code: 'unmapped_member', side, packageId: memberPkgId });
      }
      continue;
    }

    const deps = snapshot.resolveNodes.get(memberPkgId);
    if (deps === undefined) continue;

    for (const dep of deps) {
      const depKinds = dep.dep_kinds;
      if (
        dep.name === undefined ||
        depKinds === undefined ||
        depKinds === null ||
        depKinds.length === 0
      )
        continue;

      const alias = normalizeAlias(dep.name);
      let resolved: ResolvedTarget;
      if (!snapshot.packages.has(dep.pkg)) {
        resolved = {
          kind: 'unresolved',
          packageId: dep.pkg,
          label: `unresolved:${dep.pkg}`,
        };
      } else if (snapshot.memberIds.has(dep.pkg)) {
        const targetMemberId = pkgToMember.get(dep.pkg);
        if (targetMemberId === undefined || ambiguousPkgs.has(dep.pkg)) {
          complete = false;
          if (targetMemberId === undefined) {
            diagnostics.push({ code: 'unmapped_member', side, packageId: dep.pkg });
          }
          resolved = {
            kind: 'unresolved',
            packageId: dep.pkg,
            label: `unresolved:${dep.pkg}`,
          };
        } else {
          resolved = {
            kind: 'workspace',
            memberId: targetMemberId,
            packageId: dep.pkg,
            label: `workspace:${targetMemberId}`,
          };
        }
      } else {
        resolved = {
          kind: 'external',
          packageId: dep.pkg,
          label: `external:${dep.pkg}`,
        };
      }

      for (const kindEntry of depKinds) {
        const kind = kindEntry.kind ?? 'normal';
        const target = kindEntry.target ?? null;
        const key = edgeKey(fromMemberId, alias, kind, target);
        let bucket = buckets.get(key);
        if (bucket === undefined) {
          bucket = {
            fromMemberId,
            alias,
            kind,
            target,
            targets: new Map<string, ResolvedTarget>(),
          };
          buckets.set(key, bucket);
        }
        bucket.targets.set(resolved.label, resolved);
      }
    }
  }

  return { complete, buckets };
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoRenamedEdgeDiagnostic[],
): readonly CargoRenamedEdgeDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoRenamedEdgeDiagnostic[] = [];
  for (const item of diagnostics) {
    const key = `${item.code}\0${item.side ?? ''}\0${item.packageId ?? ''}\0${item.memberId ?? ''}\0${item.alias ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique.sort(
    (a, b) =>
      compareNames(a.code, b.code) ||
      compareNames(a.side ?? '', b.side ?? '') ||
      compareNames(a.packageId ?? '', b.packageId ?? '') ||
      compareNames(a.memberId ?? '', b.memberId ?? '') ||
      compareNames(a.alias ?? '', b.alias ?? ''),
  );
}

const emptySummary: CargoRenamedEdgeSummary = {
  renamedCount: 0,
  unchangedWorkspaceCount: 0,
  versionBumpedWorkspaceCount: 0,
  externalCount: 0,
  unmatchedBaseCount: 0,
  unmatchedHeadCount: 0,
  ambiguousCount: 0,
};

export function compareCargoRenamedEdgeTargets(
  input: CargoRenamedEdgeComparisonInput,
): CargoRenamedEdgeComparisonResult {
  if (!isRecord(input)) return invalid();

  const diagnostics: CargoRenamedEdgeDiagnostic[] = [];
  const baseSnapshot = parseMetadata('base', input['base'], diagnostics);
  const headSnapshot = parseMetadata('head', input['head'], diagnostics);
  const identities = parseIdentities(input['memberIdentities'], diagnostics);

  const baseEdges = collectEdges(
    'base',
    baseSnapshot,
    identities.basePkgToMember,
    identities.ambiguousBasePkgs,
    diagnostics,
  );
  const headEdges = collectEdges(
    'head',
    headSnapshot,
    identities.headPkgToMember,
    identities.ambiguousHeadPkgs,
    diagnostics,
  );

  const complete = baseEdges.complete && headEdges.complete && !identities.hasIdentityConflict;
  if (!complete) {
    return {
      adapterVersion: CARGO_RENAMED_EDGE_TARGETS_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: false,
      renamedEdges: [],
      ambiguousEdges: [],
      diagnostics: sortAndDedupDiagnostics(diagnostics),
      summary: emptySummary,
    };
  }

  const allKeys = new Set<string>([...baseEdges.buckets.keys(), ...headEdges.buckets.keys()]);
  const renamedEdges: CargoRenamedEdgeRecord[] = [];
  const ambiguousEdges: CargoAmbiguousEdgeRecord[] = [];
  let unchangedWorkspaceCount = 0;
  let versionBumpedWorkspaceCount = 0;
  let externalCount = 0;
  let unmatchedBaseCount = 0;
  let unmatchedHeadCount = 0;

  for (const key of allKeys) {
    const baseBucket = baseEdges.buckets.get(key);
    const headBucket = headEdges.buckets.get(key);

    const baseTargetList = [...(baseBucket?.targets.values() ?? [])];
    const headTargetList = [...(headBucket?.targets.values() ?? [])];
    const baseAmbiguous = baseTargetList.length > 1;
    const headAmbiguous = headTargetList.length > 1;
    const bucket = (baseBucket ?? headBucket)!;

    if (baseAmbiguous || headAmbiguous) {
      ambiguousEdges.push({
        fromMemberId: bucket.fromMemberId,
        alias: bucket.alias,
        kind: bucket.kind,
        target: bucket.target,
        baseTargets: baseTargetList.map((entry) => entry.label).sort(compareNames),
        headTargets: headTargetList.map((entry) => entry.label).sort(compareNames),
      });
      if (baseAmbiguous) {
        diagnostics.push({
          code: 'ambiguous_edge_target',
          side: 'base',
          memberId: bucket.fromMemberId,
          alias: bucket.alias,
        });
      }
      if (headAmbiguous) {
        diagnostics.push({
          code: 'ambiguous_edge_target',
          side: 'head',
          memberId: bucket.fromMemberId,
          alias: bucket.alias,
        });
      }
      continue;
    }
    if (headBucket === undefined) {
      unmatchedBaseCount += 1;
      continue;
    }
    if (baseBucket === undefined) {
      unmatchedHeadCount += 1;
      continue;
    }

    const oldTarget = baseTargetList[0]!;
    const newTarget = headTargetList[0]!;
    if (oldTarget.kind === 'external' || newTarget.kind === 'external') {
      externalCount += 1;
      continue;
    }
    if (oldTarget.kind !== 'workspace' || newTarget.kind !== 'workspace') {
      continue;
    }

    if (oldTarget.memberId === newTarget.memberId) {
      unchangedWorkspaceCount += 1;
      const oldVersion = baseSnapshot.versions.get(oldTarget.packageId);
      const newVersion = headSnapshot.versions.get(newTarget.packageId);
      if (oldVersion !== undefined && newVersion !== undefined && oldVersion !== newVersion) {
        versionBumpedWorkspaceCount += 1;
      }
      continue;
    }

    renamedEdges.push({
      fromMemberId: headBucket.fromMemberId,
      alias: headBucket.alias,
      kind: headBucket.kind,
      target: headBucket.target,
      oldTargetMemberId: oldTarget.memberId!,
      newTargetMemberId: newTarget.memberId!,
      oldTargetPackageId: oldTarget.packageId,
      newTargetPackageId: newTarget.packageId,
    });
  }

  renamedEdges.sort(
    (a, b) =>
      compareNames(a.fromMemberId, b.fromMemberId) ||
      compareNames(a.alias, b.alias) ||
      compareNames(a.kind, b.kind) ||
      compareNames(a.target ?? '', b.target ?? ''),
  );

  ambiguousEdges.sort(
    (a, b) =>
      compareNames(a.fromMemberId, b.fromMemberId) ||
      compareNames(a.alias, b.alias) ||
      compareNames(a.kind, b.kind) ||
      compareNames(a.target ?? '', b.target ?? ''),
  );

  return {
    adapterVersion: CARGO_RENAMED_EDGE_TARGETS_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    renamedEdges,
    ambiguousEdges,
    diagnostics: sortAndDedupDiagnostics(diagnostics),
    summary: {
      renamedCount: renamedEdges.length,
      unchangedWorkspaceCount,
      versionBumpedWorkspaceCount,
      externalCount,
      unmatchedBaseCount,
      unmatchedHeadCount,
      ambiguousCount: ambiguousEdges.length,
    },
  };
}
