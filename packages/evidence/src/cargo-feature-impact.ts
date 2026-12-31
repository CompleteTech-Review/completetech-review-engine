import {
  compareCargoFeatureEdges,
  type CargoDependencyKind,
  type CargoFeatureEdgeDiagnostic,
  type CargoFeatureEdgeObservation,
  type CargoFeatureEdgeRecord,
  type CargoPackageCorrespondence,
} from './cargo-feature-edges.js';

/**
 * Connects newly activated optional Cargo dependency edges to retained
 * workspace members using deterministic shortest-path witnesses.
 * Never invokes Cargo, reads the filesystem, claims a build executed,
 * or mutates input data.
 */
export const CARGO_FEATURE_IMPACT_VERSION = '1.0.0';

const DEFAULT_MAX_WITNESS_LENGTH = 32;
const MIN_WITNESS_LENGTH = 2;
const MAX_WITNESS_LENGTH_LIMIT = 256;
const MAX_IMPACT_RECORDS = 10_000;

export interface CargoFeatureImpactInput {
  readonly base: CargoFeatureEdgeObservation;
  readonly head: CargoFeatureEdgeObservation;
  readonly correspondence: readonly CargoPackageCorrespondence[];
  readonly maxWitnessLength?: number;
  readonly maxImpactRecords?: number;
}

export type CargoFeatureImpactReachability =
  | 'first_time_direct'
  | 'first_time_transitive'
  | 'already_reachable_new_direct_edge'
  | 'already_reachable_new_transitive_edge';

export interface CargoFeatureImpactRoot {
  readonly root: string;
  readonly rootPackageIds: { readonly base: string; readonly head: string };
  readonly reachability: CargoFeatureImpactReachability;
  readonly newlyReachable: boolean;
  readonly witness: readonly string[];
  readonly witnessLength: number;
  readonly witnessTruncated: boolean;
  readonly existingBasePath?: readonly string[];
  readonly existingBasePathLength?: number;
  readonly existingBasePathTruncated?: boolean;
}

export interface CargoFeatureActivatedEdgeImpact {
  readonly edge: {
    readonly from: string;
    readonly to: string;
    readonly kind: CargoDependencyKind;
    readonly target: string | null;
    readonly optional: true;
    readonly headPackageIds: { readonly from: string; readonly to: string };
  };
  readonly affectedRoots: readonly CargoFeatureImpactRoot[];
}

export type CargoFeatureImpactDiagnostic =
  | CargoFeatureEdgeDiagnostic
  | (Omit<CargoFeatureEdgeDiagnostic, 'code'> & {
      readonly code: 'missing_dependency_node' | 'impact_limit_exceeded';
    });

export interface CargoFeatureImpactResult {
  readonly adapterVersion: typeof CARGO_FEATURE_IMPACT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly maxWitnessLength: number;
  readonly retainedMemberCount: number;
  readonly diagnostics: readonly CargoFeatureImpactDiagnostic[];
  readonly impacts: readonly CargoFeatureActivatedEdgeImpact[];
}

const invalid = (): never => {
  throw new Error('invalid cargo feature impact input');
};

const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseMaxWitnessLength(value: unknown): number {
  if (value === undefined) return DEFAULT_MAX_WITNESS_LENGTH;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_WITNESS_LENGTH ||
    value > MAX_WITNESS_LENGTH_LIMIT
  ) {
    return invalid();
  }
  return value;
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoFeatureImpactDiagnostic[],
): readonly CargoFeatureImpactDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoFeatureImpactDiagnostic[] = [];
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

function buildAdjacency(
  edges: readonly CargoFeatureEdgeRecord[],
  side: 'base' | 'head',
): Map<string, string[]> {
  const adjacency = new Map<string, Set<string>>();
  const ensure = (node: string): Set<string> => {
    let set = adjacency.get(node);
    if (!set) {
      set = new Set<string>();
      adjacency.set(node, set);
    }
    return set;
  };

  for (const edge of edges) {
    const include =
      side === 'base'
        ? edge.status === 'present_in_both' || edge.status === 'removed'
        : edge.status === 'present_in_both' ||
          edge.status === 'added' ||
          edge.status === 'newly_enabled_optional';
    if (!include) continue;
    ensure(edge.from).add(edge.to);
    ensure(edge.to);
  }

  const sorted = new Map<string, string[]>();
  for (const [node, neighbors] of [...adjacency].sort(([a], [b]) => compareNames(a, b))) {
    sorted.set(node, [...neighbors].sort(compareNames));
  }
  return sorted;
}

function reverseAdjacency(graph: Map<string, string[]>): Map<string, string[]> {
  const reverse = new Map<string, string[]>();
  for (const node of graph.keys()) reverse.set(node, []);
  for (const [from, neighbors] of graph) {
    for (const to of neighbors) {
      const list = reverse.get(to);
      if (list) list.push(from);
      else reverse.set(to, [from]);
    }
  }
  for (const callers of reverse.values()) callers.sort(compareNames);
  return reverse;
}

function computeDistanceTo(
  reverse: Map<string, string[]>,
  target: string,
  forbidden?: string,
): Map<string, number> {
  const distance = new Map<string, number>();
  if (target === forbidden) return distance;
  distance.set(target, 0);
  const queue = [target];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]!;
    const currentDist = distance.get(current)!;
    const callers = reverse.get(current);
    if (!callers) continue;
    for (const caller of callers) {
      if (caller === forbidden || distance.has(caller)) continue;
      distance.set(caller, currentDist + 1);
      queue.push(caller);
    }
  }
  return distance;
}

function reconstructShortestPath(
  graph: Map<string, string[]>,
  distance: Map<string, number>,
  start: string,
  end: string,
  forbidden: string | undefined,
  maxLength: number,
): string[] | null {
  if (!distance.has(start)) return null;
  const path = [start];
  let current = start;
  while (current !== end && path.length < maxLength) {
    const nextDist = distance.get(current)! - 1;
    const neighbors = graph.get(current) ?? [];
    const next = neighbors.find(
      (candidate) => candidate !== forbidden && distance.get(candidate) === nextDist,
    );
    if (next === undefined) return null;
    path.push(next);
    current = next;
  }
  return path;
}

function resolveRetainedMembers(
  baseMemberIds: readonly string[],
  headMemberIds: readonly string[],
  correspondence: readonly CargoPackageCorrespondence[],
): {
  readonly retained: readonly {
    readonly canonicalId: string;
    readonly base: string;
    readonly head: string;
  }[];
  readonly diagnostics: CargoFeatureEdgeDiagnostic[];
} {
  const baseToCanonical = new Map<string, string>();
  const headToCanonical = new Map<string, string>();
  const diagnostics: CargoFeatureEdgeDiagnostic[] = [];

  for (const entry of correspondence) {
    if (entry.basePackageId !== undefined && !baseToCanonical.has(entry.basePackageId)) {
      baseToCanonical.set(entry.basePackageId, entry.canonicalId);
    }
    if (entry.headPackageId !== undefined && !headToCanonical.has(entry.headPackageId)) {
      headToCanonical.set(entry.headPackageId, entry.canonicalId);
    }
  }

  const baseCanonicalToPkg = new Map<string, string>();
  for (const pkgId of baseMemberIds) {
    const canonicalId = baseToCanonical.get(pkgId);
    if (canonicalId === undefined) {
      diagnostics.push({ code: 'unmapped_package_ref', side: 'base', packageId: pkgId });
      continue;
    }
    baseCanonicalToPkg.set(canonicalId, pkgId);
  }

  const headCanonicalToPkg = new Map<string, string>();
  for (const pkgId of headMemberIds) {
    const canonicalId = headToCanonical.get(pkgId);
    if (canonicalId === undefined) {
      diagnostics.push({ code: 'unmapped_package_ref', side: 'head', packageId: pkgId });
      continue;
    }
    headCanonicalToPkg.set(canonicalId, pkgId);
  }

  const retained: { canonicalId: string; base: string; head: string }[] = [];
  for (const [canonicalId, basePkg] of baseCanonicalToPkg) {
    const headPkg = headCanonicalToPkg.get(canonicalId);
    if (headPkg !== undefined) {
      retained.push({ canonicalId, base: basePkg, head: headPkg });
    }
  }
  retained.sort((a, b) => compareNames(a.canonicalId, b.canonicalId));
  return { retained, diagnostics };
}

export function compareCargoFeatureImpact(
  input: CargoFeatureImpactInput,
): CargoFeatureImpactResult {
  if (!isRecord(input)) return invalid();
  const maxWitnessLength = parseMaxWitnessLength(input['maxWitnessLength']);
  const maxImpactRecords =
    input['maxImpactRecords'] === undefined ? MAX_IMPACT_RECORDS : input['maxImpactRecords'];
  if (
    typeof maxImpactRecords !== 'number' ||
    !Number.isInteger(maxImpactRecords) ||
    maxImpactRecords < 1 ||
    maxImpactRecords > MAX_IMPACT_RECORDS
  )
    return invalid();

  let edgeResult;
  try {
    edgeResult = compareCargoFeatureEdges({
      base: input['base'] as CargoFeatureEdgeObservation,
      head: input['head'] as CargoFeatureEdgeObservation,
      correspondence: input['correspondence'] as readonly CargoPackageCorrespondence[],
    });
  } catch {
    return invalid();
  }

  const memberResolution = resolveRetainedMembers(
    input.base.metadata.workspace_members,
    input.head.metadata.workspace_members,
    input.correspondence,
  );

  const missingNodes: CargoFeatureImpactDiagnostic[] = [];
  for (const side of ['base', 'head'] as const) {
    const nodes = input[side].metadata.resolve?.nodes;
    if (!nodes) continue;
    const nodeIds = new Set(nodes.map((node) => node.id));
    for (const node of nodes) {
      for (const dep of node.deps ?? []) {
        if (!nodeIds.has(dep.pkg)) {
          missingNodes.push({ code: 'missing_dependency_node', side, packageId: dep.pkg });
        }
      }
      for (const depId of node.deps === undefined ? (node.dependencies ?? []) : []) {
        if (!nodeIds.has(depId)) {
          missingNodes.push({ code: 'missing_dependency_node', side, packageId: depId });
        }
      }
    }
  }

  const diagnostics = sortAndDedupDiagnostics([
    ...edgeResult.diagnostics,
    ...memberResolution.diagnostics,
    ...missingNodes,
  ]);

  if (edgeResult.status !== 'compared' || diagnostics.length > 0) {
    return {
      adapterVersion: CARGO_FEATURE_IMPACT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: edgeResult.complete && missingNodes.length === 0,
      maxWitnessLength,
      retainedMemberCount: 0,
      diagnostics,
      impacts: [],
    };
  }

  const activatedEdges = edgeResult.edges.filter(
    (edge) => edge.status === 'newly_enabled_optional' && edge.headPackageIds !== undefined,
  );

  if (activatedEdges.length === 0) {
    return {
      adapterVersion: CARGO_FEATURE_IMPACT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      status: 'compared',
      complete: true,
      maxWitnessLength,
      retainedMemberCount: memberResolution.retained.length,
      diagnostics: [],
      impacts: [],
    };
  }

  const baseGraph = buildAdjacency(edgeResult.edges, 'base');
  const headGraph = buildAdjacency(edgeResult.edges, 'head');
  const baseReverse = reverseAdjacency(baseGraph);
  const headReverse = reverseAdjacency(headGraph);

  const impacts: CargoFeatureActivatedEdgeImpact[] = [];
  let recordCount = 0;

  for (const edge of activatedEdges) {
    const baseDistanceToTarget = computeDistanceTo(baseReverse, edge.to);
    const headDistanceToEdgeFrom = computeDistanceTo(headReverse, edge.from, edge.to);
    const affectedRoots: CargoFeatureImpactRoot[] = [];

    for (const member of memberResolution.retained) {
      const prefixDistance = headDistanceToEdgeFrom.get(member.canonicalId);
      if (prefixDistance === undefined) continue;
      if (++recordCount > maxImpactRecords) {
        return {
          adapterVersion: CARGO_FEATURE_IMPACT_VERSION,
          evidenceCeiling: 'static_tool',
          evidenceLevel: null,
          status: 'inconclusive',
          complete: false,
          maxWitnessLength,
          retainedMemberCount: memberResolution.retained.length,
          diagnostics: [{ code: 'impact_limit_exceeded' }],
          impacts: [],
        };
      }
      const witnessLength = prefixDistance + 2;
      const witness = reconstructShortestPath(
        headGraph,
        headDistanceToEdgeFrom,
        member.canonicalId,
        edge.from,
        edge.to,
        maxWitnessLength,
      )!;
      if (witness.length < maxWitnessLength) witness.push(edge.to);
      const baseDistance = baseDistanceToTarget.get(member.canonicalId);
      const existingBase =
        baseDistance === undefined
          ? null
          : reconstructShortestPath(
              baseGraph,
              baseDistanceToTarget,
              member.canonicalId,
              edge.to,
              undefined,
              maxWitnessLength,
            )!;
      const isDirect = member.canonicalId === edge.from;
      const newlyReachable = existingBase === null;

      let reachability: CargoFeatureImpactReachability;
      if (newlyReachable) {
        reachability = isDirect ? 'first_time_direct' : 'first_time_transitive';
      } else {
        reachability = isDirect
          ? 'already_reachable_new_direct_edge'
          : 'already_reachable_new_transitive_edge';
      }

      if (existingBase !== null) {
        const baseLength = baseDistance! + 1;
        affectedRoots.push({
          root: member.canonicalId,
          rootPackageIds: { base: member.base, head: member.head },
          reachability,
          newlyReachable,
          witness,
          witnessLength,
          witnessTruncated: witnessLength > maxWitnessLength,
          existingBasePath: existingBase,
          existingBasePathLength: baseLength,
          existingBasePathTruncated: baseLength > maxWitnessLength,
        });
      } else {
        affectedRoots.push({
          root: member.canonicalId,
          rootPackageIds: { base: member.base, head: member.head },
          reachability,
          newlyReachable,
          witness,
          witnessLength,
          witnessTruncated: witnessLength > maxWitnessLength,
        });
      }
    }

    impacts.push({
      edge: {
        from: edge.from,
        to: edge.to,
        kind: edge.kind,
        target: edge.target,
        optional: true,
        headPackageIds: edge.headPackageIds!,
      },
      affectedRoots,
    });
  }

  return {
    adapterVersion: CARGO_FEATURE_IMPACT_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    maxWitnessLength,
    retainedMemberCount: memberResolution.retained.length,
    diagnostics: [],
    impacts,
  };
}
