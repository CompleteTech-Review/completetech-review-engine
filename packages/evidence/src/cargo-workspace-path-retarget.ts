import type { CargoDependencyKind, CargoDepKindInfo } from './cargo-feature-edges.js';
import type {
  CargoMetadataDep,
  CargoMetadataNode,
  CargoMetadataPackage,
} from './cargo-workspace-graph.js';

/**
 * Detects when a stable Cargo dependency alias resolves to a different local
 * workspace member through a changed manifest path across two caller-decoded
 * metadata snapshots. Distinguishes matched directory moves from switches to a
 * different member. Never invokes Cargo, resolves crates remotely, reads the
 * filesystem, or mutates input.
 */
export const CARGO_WORKSPACE_PATH_RETARGET_VERSION = '1.0.0';

const PACKAGE_LIMIT = 1000;
const EDGE_LIMIT = 10000;
const PACKAGE_ID_LIMIT = 1024;
const MEMBER_ID_LIMIT = 256;
const IDENTITY_LIMIT = 2000;
const ALIAS_LIMIT = 256;
const TARGET_LIMIT = 256;
const DEP_KIND_LIMIT = 32;
const PATH_LIMIT = 1024;
const NAME_LIMIT = 256;

export interface CargoPathRetargetPackage extends CargoMetadataPackage {
  readonly manifest_path?: string | null;
  readonly source?: string | null;
}

export interface CargoPathRetargetDep extends CargoMetadataDep {
  readonly dep_kinds?: readonly CargoDepKindInfo[] | null;
}

export interface CargoPathRetargetNode extends Omit<CargoMetadataNode, 'deps'> {
  readonly deps?: readonly CargoPathRetargetDep[];
}

export interface CargoPathRetargetMetadata {
  readonly packages: readonly CargoPathRetargetPackage[];
  readonly workspace_members: readonly string[];
  readonly workspace_root?: string | null;
  readonly resolve?: { readonly nodes: readonly CargoPathRetargetNode[] } | null;
}

export interface CargoWorkspaceMemberCorrespondence {
  readonly memberId: string;
  readonly basePackageId?: string;
  readonly headPackageId?: string;
}

export interface CargoWorkspacePathRetargetInput {
  readonly base: CargoPathRetargetMetadata;
  readonly head: CargoPathRetargetMetadata;
  readonly memberCorrespondence: readonly CargoWorkspaceMemberCorrespondence[];
}

export type CargoWorkspacePathRetargetClassification =
  'retargeted_member' | 'matched_directory_move';

export interface CargoWorkspacePathRetargetRecord {
  readonly classification: CargoWorkspacePathRetargetClassification;
  readonly fromMemberId: string;
  readonly baseConsumerManifestPath: string;
  readonly headConsumerManifestPath: string;
  readonly alias: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly oldTargetMemberId: string;
  readonly newTargetMemberId: string;
  readonly oldTargetPackageId: string;
  readonly newTargetPackageId: string;
  readonly oldTargetManifestPath: string;
  readonly newTargetManifestPath: string;
  readonly oldTargetPackageName: string;
  readonly newTargetPackageName: string;
  readonly oldTargetVersion: string | null;
  readonly newTargetVersion: string | null;
  readonly samePackageName: boolean;
  readonly samePackageVersion: boolean;
  readonly affectedManifests: readonly string[];
}

export interface CargoWorkspacePathAmbiguousEdgeRecord {
  readonly fromMemberId: string;
  readonly alias: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly baseTargets: readonly string[];
  readonly headTargets: readonly string[];
}

export type CargoWorkspacePathRetargetDiagnosticCode =
  | 'resolve_absent'
  | 'missing_member_node'
  | 'unresolved_package_ref'
  | 'missing_dep_kinds'
  | 'missing_dep_alias'
  | 'missing_manifest_path'
  | 'unmapped_member'
  | 'ambiguous_member_correspondence'
  | 'ambiguous_edge_target';

export interface CargoWorkspacePathRetargetDiagnostic {
  readonly code: CargoWorkspacePathRetargetDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly packageId?: string;
  readonly memberId?: string;
  readonly alias?: string;
}

export interface CargoWorkspacePathRetargetSummary {
  readonly retargetedCount: number;
  readonly matchedDirectoryMoveCount: number;
  readonly samePathMemberSwitchCount: number;
  readonly unchangedWorkspaceCount: number;
  readonly externalCount: number;
  readonly unmatchedBaseCount: number;
  readonly unmatchedHeadCount: number;
  readonly ambiguousCount: number;
}

export interface CargoWorkspacePathRetargetResult {
  readonly adapterVersion: typeof CARGO_WORKSPACE_PATH_RETARGET_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly retargetedEdges: readonly CargoWorkspacePathRetargetRecord[];
  readonly movedMemberEdges: readonly CargoWorkspacePathRetargetRecord[];
  readonly ambiguousEdges: readonly CargoWorkspacePathAmbiguousEdgeRecord[];
  readonly affectedManifests: readonly string[];
  readonly diagnostics: readonly CargoWorkspacePathRetargetDiagnostic[];
  readonly summary: CargoWorkspacePathRetargetSummary;
}

interface ParsedPackage {
  readonly id: string;
  readonly name: string;
  readonly version: string | null;
  readonly manifestPath: string | null;
}

interface ResolvedTarget {
  readonly kind: 'workspace' | 'external' | 'unresolved';
  readonly memberId?: string;
  readonly packageId: string;
  readonly packageName?: string;
  readonly version?: string | null;
  readonly manifestPath?: string;
  readonly label: string;
}

interface EdgeBucket {
  readonly fromMemberId: string;
  readonly consumerManifestPath: string;
  readonly alias: string;
  readonly kind: CargoDependencyKind;
  readonly target: string | null;
  readonly targets: Map<string, ResolvedTarget>;
}

interface ParsedSnapshot {
  readonly complete: boolean;
  readonly packages: Map<string, ParsedPackage>;
  readonly memberIds: Set<string>;
  readonly resolveNodes: Map<string, readonly CargoPathRetargetDep[]>;
}

const invalid = (): never => {
  throw new Error('invalid cargo workspace path retarget input');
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
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    !value.includes('\0')
  );
}

function normalizeAlias(name: string): string {
  return name.replace(/-/g, '_');
}

function normalizeLexicalPath(rawPath: string): string {
  const slashPath = rawPath.replace(/\\/g, '/');
  const isAbsolute = slashPath.startsWith('/');
  const parts = slashPath.split('/');
  const normalized: string[] = [];

  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (normalized.length > 0 && normalized[normalized.length - 1] !== '..') {
        normalized.pop();
      } else if (!isAbsolute) {
        normalized.push('..');
      }
      continue;
    }
    normalized.push(part);
  }

  const joined = normalized.join('/');
  return isAbsolute ? `/${joined}` : joined;
}

function normalizeManifestPath(rawManifestPath: string, workspaceRoot: string | null): string {
  const normalizedManifest = normalizeLexicalPath(rawManifestPath);
  if (normalizedManifest.length === 0) return invalid();
  if (workspaceRoot === null) return normalizedManifest;

  const prefix = workspaceRoot.endsWith('/') ? workspaceRoot : `${workspaceRoot}/`;
  if (normalizedManifest.startsWith(prefix)) {
    const relative = normalizedManifest.slice(prefix.length);
    if (relative.length > 0) return relative;
  }
  return normalizedManifest;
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

function parseCorrespondence(
  raw: unknown,
  diagnostics: CargoWorkspacePathRetargetDiagnostic[],
): {
  readonly basePkgToMember: Map<string, string>;
  readonly headPkgToMember: Map<string, string>;
  readonly ambiguousBasePkgs: Set<string>;
  readonly ambiguousHeadPkgs: Set<string>;
  readonly hasConflict: boolean;
} {
  if (!isDenseArray(raw) || raw.length > IDENTITY_LIMIT) return invalid();

  const basePkgToMember = new Map<string, string>();
  const headPkgToMember = new Map<string, string>();
  const memberToBasePkg = new Map<string, string>();
  const memberToHeadPkg = new Map<string, string>();
  const ambiguousBasePkgs = new Set<string>();
  const ambiguousHeadPkgs = new Set<string>();
  let hasConflict = false;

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
      hasConflict = true;
      ambiguousPkgs.add(packageId);
      diagnostics.push({ code: 'ambiguous_member_correspondence', side, packageId });
    } else {
      pkgToMember.set(packageId, memberId);
    }

    const existingPkg = memberToPkg.get(memberId);
    if (existingPkg !== undefined && existingPkg !== packageId) {
      hasConflict = true;
      ambiguousPkgs.add(existingPkg);
      ambiguousPkgs.add(packageId);
      diagnostics.push({ code: 'ambiguous_member_correspondence', side, memberId });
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
    hasConflict,
  };
}

function parseMetadata(
  side: 'base' | 'head',
  raw: unknown,
  diagnostics: CargoWorkspacePathRetargetDiagnostic[],
): ParsedSnapshot {
  if (!isRecord(raw)) return invalid();

  const rawWorkspaceRoot = raw['workspace_root'];
  let workspaceRoot: string | null = null;
  if (rawWorkspaceRoot !== undefined && rawWorkspaceRoot !== null) {
    if (!validBoundedString(rawWorkspaceRoot, PATH_LIMIT)) return invalid();
    workspaceRoot = normalizeLexicalPath(rawWorkspaceRoot);
  }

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

  const packages = new Map<string, ParsedPackage>();
  for (const entry of rawPackages) {
    if (!isRecord(entry)) return invalid();
    const id = entry['id'];
    const name = entry['name'];
    const version = entry['version'];
    const rawManifestPath = entry['manifest_path'];

    if (
      !validBoundedString(id, PACKAGE_ID_LIMIT) ||
      !validBoundedString(name, NAME_LIMIT) ||
      packages.has(id)
    ) {
      return invalid();
    }
    if (version !== undefined && !validBoundedString(version, PACKAGE_ID_LIMIT)) {
      return invalid();
    }
    let manifestPath: string | null = null;
    if (rawManifestPath !== undefined && rawManifestPath !== null) {
      if (!validBoundedString(rawManifestPath, PATH_LIMIT)) return invalid();
      manifestPath = normalizeManifestPath(rawManifestPath, workspaceRoot);
    }

    packages.set(id, {
      id,
      name,
      version: typeof version === 'string' ? version : null,
      manifestPath,
    });
  }

  let complete = true;
  const memberIds = new Set<string>();
  for (const id of rawMembers) {
    if (!validBoundedString(id, PACKAGE_ID_LIMIT) || memberIds.has(id)) return invalid();
    memberIds.add(id);
    const pkg = packages.get(id);
    if (pkg === undefined) {
      complete = false;
      diagnostics.push({ code: 'unresolved_package_ref', side, packageId: id });
    } else if (pkg.manifestPath === null) {
      complete = false;
      diagnostics.push({ code: 'missing_manifest_path', side, packageId: id });
    }
  }

  const resolveNodes = new Map<string, readonly CargoPathRetargetDep[]>();
  const rawResolve = raw['resolve'];

  if (rawResolve === undefined || rawResolve === null) {
    complete = false;
    diagnostics.push({ code: 'resolve_absent', side });
    return { complete, packages, memberIds, resolveNodes };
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
    ) {
      return invalid();
    }

    const parsedDeps: CargoPathRetargetDep[] = [];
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

  for (const memberPkgId of memberIds) {
    if (!resolveNodes.has(memberPkgId)) {
      complete = false;
      diagnostics.push({ code: 'missing_member_node', side, packageId: memberPkgId });
    }
  }

  return { complete, packages, memberIds, resolveNodes };
}

function collectEdges(
  side: 'base' | 'head',
  snapshot: ParsedSnapshot,
  pkgToMember: Map<string, string>,
  ambiguousPkgs: Set<string>,
  diagnostics: CargoWorkspacePathRetargetDiagnostic[],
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

    const consumerPkg = snapshot.packages.get(memberPkgId);
    if (consumerPkg === undefined || consumerPkg.manifestPath === null) continue;

    const deps = snapshot.resolveNodes.get(memberPkgId);
    if (deps === undefined) continue;

    for (const dep of deps) {
      const depKinds = dep.dep_kinds;
      if (
        dep.name === undefined ||
        depKinds === undefined ||
        depKinds === null ||
        depKinds.length === 0
      ) {
        continue;
      }

      const alias = normalizeAlias(dep.name);
      const targetPkg = snapshot.packages.get(dep.pkg);
      let resolved: ResolvedTarget;

      if (targetPkg === undefined) {
        resolved = {
          kind: 'unresolved',
          packageId: dep.pkg,
          label: `unresolved:${dep.pkg}`,
        };
      } else if (snapshot.memberIds.has(dep.pkg)) {
        const targetMemberId = pkgToMember.get(dep.pkg);
        if (
          targetMemberId === undefined ||
          ambiguousPkgs.has(dep.pkg) ||
          targetPkg.manifestPath === null
        ) {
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
            packageName: targetPkg.name,
            version: targetPkg.version,
            manifestPath: targetPkg.manifestPath,
            label: `workspace:${targetMemberId}:${targetPkg.manifestPath}`,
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
            consumerManifestPath: consumerPkg.manifestPath,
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

function sortAndDedupStrings(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].sort(compareNames);
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoWorkspacePathRetargetDiagnostic[],
): readonly CargoWorkspacePathRetargetDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoWorkspacePathRetargetDiagnostic[] = [];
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

function compareRecords(
  a: CargoWorkspacePathRetargetRecord,
  b: CargoWorkspacePathRetargetRecord,
): number {
  return (
    compareNames(a.fromMemberId, b.fromMemberId) ||
    compareNames(a.alias, b.alias) ||
    compareNames(a.kind, b.kind) ||
    compareNames(a.target ?? '', b.target ?? '')
  );
}

const emptySummary: CargoWorkspacePathRetargetSummary = {
  retargetedCount: 0,
  matchedDirectoryMoveCount: 0,
  samePathMemberSwitchCount: 0,
  unchangedWorkspaceCount: 0,
  externalCount: 0,
  unmatchedBaseCount: 0,
  unmatchedHeadCount: 0,
  ambiguousCount: 0,
};

export function detectCargoWorkspacePathRetargets(
  input: CargoWorkspacePathRetargetInput,
): CargoWorkspacePathRetargetResult {
  if (!isRecord(input)) return invalid();

  const diagnostics: CargoWorkspacePathRetargetDiagnostic[] = [];
  const baseSnapshot = parseMetadata('base', input['base'], diagnostics);
  const headSnapshot = parseMetadata('head', input['head'], diagnostics);
  const correspondence = parseCorrespondence(input['memberCorrespondence'], diagnostics);

  const baseEdges = collectEdges(
    'base',
    baseSnapshot,
    correspondence.basePkgToMember,
    correspondence.ambiguousBasePkgs,
    diagnostics,
  );
  const headEdges = collectEdges(
    'head',
    headSnapshot,
    correspondence.headPkgToMember,
    correspondence.ambiguousHeadPkgs,
    diagnostics,
  );

  const complete = baseEdges.complete && headEdges.complete && !correspondence.hasConflict;
  if (!complete) {
    return {
      adapterVersion: CARGO_WORKSPACE_PATH_RETARGET_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: false,
      retargetedEdges: [],
      movedMemberEdges: [],
      ambiguousEdges: [],
      affectedManifests: [],
      diagnostics: sortAndDedupDiagnostics(diagnostics),
      summary: emptySummary,
    };
  }

  const allKeys = new Set<string>([...baseEdges.buckets.keys(), ...headEdges.buckets.keys()]);
  const retargetedEdges: CargoWorkspacePathRetargetRecord[] = [];
  const movedMemberEdges: CargoWorkspacePathRetargetRecord[] = [];
  const ambiguousEdges: CargoWorkspacePathAmbiguousEdgeRecord[] = [];
  const affectedManifestSet = new Set<string>();

  let samePathMemberSwitchCount = 0;
  let unchangedWorkspaceCount = 0;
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

    const oldManifest = oldTarget.manifestPath!;
    const newManifest = newTarget.manifestPath!;
    const sameMember = oldTarget.memberId === newTarget.memberId;
    const sameManifestPath = oldManifest === newManifest;

    if (sameMember && sameManifestPath) {
      unchangedWorkspaceCount += 1;
      continue;
    }

    if (!sameMember && sameManifestPath) {
      samePathMemberSwitchCount += 1;
      continue;
    }

    const affectedManifests = sortAndDedupStrings([
      baseBucket.consumerManifestPath,
      headBucket.consumerManifestPath,
      oldManifest,
      newManifest,
    ]);

    const oldName = oldTarget.packageName!;
    const newName = newTarget.packageName!;
    const oldVersion = oldTarget.version ?? null;
    const newVersion = newTarget.version ?? null;

    const record: CargoWorkspacePathRetargetRecord = {
      classification: sameMember ? 'matched_directory_move' : 'retargeted_member',
      fromMemberId: headBucket.fromMemberId,
      baseConsumerManifestPath: baseBucket.consumerManifestPath,
      headConsumerManifestPath: headBucket.consumerManifestPath,
      alias: headBucket.alias,
      kind: headBucket.kind,
      target: headBucket.target,
      oldTargetMemberId: oldTarget.memberId!,
      newTargetMemberId: newTarget.memberId!,
      oldTargetPackageId: oldTarget.packageId,
      newTargetPackageId: newTarget.packageId,
      oldTargetManifestPath: oldManifest,
      newTargetManifestPath: newManifest,
      oldTargetPackageName: oldName,
      newTargetPackageName: newName,
      oldTargetVersion: oldVersion,
      newTargetVersion: newVersion,
      samePackageName: oldName === newName,
      samePackageVersion: oldVersion !== null && newVersion !== null && oldVersion === newVersion,
      affectedManifests,
    };

    if (sameMember) {
      movedMemberEdges.push(record);
    } else {
      retargetedEdges.push(record);
      for (const manifest of affectedManifests) {
        affectedManifestSet.add(manifest);
      }
    }
  }

  retargetedEdges.sort(compareRecords);
  movedMemberEdges.sort(compareRecords);
  ambiguousEdges.sort(
    (a, b) =>
      compareNames(a.fromMemberId, b.fromMemberId) ||
      compareNames(a.alias, b.alias) ||
      compareNames(a.kind, b.kind) ||
      compareNames(a.target ?? '', b.target ?? ''),
  );

  return {
    adapterVersion: CARGO_WORKSPACE_PATH_RETARGET_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    retargetedEdges,
    movedMemberEdges,
    ambiguousEdges,
    affectedManifests: sortAndDedupStrings(affectedManifestSet),
    diagnostics: sortAndDedupDiagnostics(diagnostics),
    summary: {
      retargetedCount: retargetedEdges.length,
      matchedDirectoryMoveCount: movedMemberEdges.length,
      samePathMemberSwitchCount,
      unchangedWorkspaceCount,
      externalCount,
      unmatchedBaseCount,
      unmatchedHeadCount,
      ambiguousCount: ambiguousEdges.length,
    },
  };
}
