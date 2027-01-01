import {
  compareCargoFeatureEdges,
  type CargoDependencyKind,
  type CargoFeatureEdgeDiagnosticCode,
  type CargoFeatureEdgeObservation,
  type CargoFeatureSelection,
  type CargoPackageCorrespondence,
} from './cargo-feature-edges.js';

/**
 * Identifies retained Cargo dependencies whose activated feature sets diverge
 * across pairs of target triples between two revisions while reusing
 * compareCargoFeatureEdges for per-target validation and edge matching.
 * Never evaluates cfg expressions, invokes Cargo, reads the filesystem, or
 * mutates input data.
 */
export const CARGO_TARGET_FEATURE_DIVERGENCE_VERSION = '1.0.0';

const TARGET_COUNT_LIMIT = 32;
const TARGET_LIMIT = 256;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;

export interface CargoTargetFeatureDivergenceInput {
  readonly targets: readonly string[];
  readonly base: readonly CargoFeatureEdgeObservation[];
  readonly head: readonly CargoFeatureEdgeObservation[];
  readonly correspondence: readonly CargoPackageCorrespondence[];
}

export type CargoTargetFeatureDivergenceDiagnosticCode =
  | CargoFeatureEdgeDiagnosticCode
  | 'missing_target_snapshot'
  | 'duplicate_target_snapshot'
  | 'unexpected_target_snapshot'
  | 'missing_node_features';

export interface CargoTargetFeatureDivergenceDiagnostic {
  readonly code: CargoTargetFeatureDivergenceDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly target?: string;
  readonly canonicalId?: string;
  readonly packageId?: string;
  readonly field?: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures';
}

export interface CargoTargetFeatureDivergencePair {
  readonly leftTarget: string;
  readonly rightTarget: string;
  readonly baseSharedFeatures: readonly string[];
  readonly headLeftFeatures: readonly string[];
  readonly headRightFeatures: readonly string[];
  readonly headLeftOnlyFeatures: readonly string[];
  readonly headRightOnlyFeatures: readonly string[];
}

export interface CargoTargetFeatureDivergenceRecord {
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly retainedTargets: readonly string[];
  readonly basePackageIds: { readonly from: string; readonly to: string };
  readonly headPackageIds: { readonly from: string; readonly to: string };
  readonly pairs: readonly CargoTargetFeatureDivergencePair[];
}

export interface CargoTargetFeatureEdgeRemovalRecord {
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly baseTargets: readonly string[];
  readonly basePackageIds?: { readonly from: string; readonly to: string };
}

export interface CargoTargetFeatureDivergenceResult {
  readonly adapterVersion: typeof CARGO_TARGET_FEATURE_DIVERGENCE_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly targets: readonly string[];
  readonly diagnostics: readonly CargoTargetFeatureDivergenceDiagnostic[];
  readonly diverged: readonly CargoTargetFeatureDivergenceRecord[];
  readonly removed: readonly CargoTargetFeatureEdgeRemovalRecord[];
}

interface NormalizedFeatureSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

interface DependencyFeatureCoverage {
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly baseTargets: Set<string>;
  readonly headTargets: Set<string>;
  readonly baseFeaturesByTarget: Map<string, readonly string[]>;
  readonly headFeaturesByTarget: Map<string, readonly string[]>;
  basePackageIds?: { readonly from: string; readonly to: string };
  headPackageIds?: { readonly from: string; readonly to: string };
}

const invalid = (): never => {
  throw new Error('invalid cargo target feature divergence input');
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

function normalizeTargets(raw: unknown): readonly string[] {
  if (!isDenseArray(raw) || raw.length === 0 || raw.length > TARGET_COUNT_LIMIT) {
    return invalid();
  }
  const unique = new Set<string>();
  for (const entry of raw) {
    if (!validBoundedString(entry, TARGET_LIMIT)) return invalid();
    unique.add(entry);
  }
  return [...unique].sort(compareNames);
}

function normalizeFeatureList(raw: unknown): readonly string[] {
  if (!isDenseArray(raw) || raw.length > FEATURE_LIMIT) {
    return invalid();
  }
  const featureSet = new Set<string>();
  for (const entry of raw) {
    if (!validBoundedString(entry, FEATURE_NAME_LIMIT)) return invalid();
    featureSet.add(entry);
  }
  return [...featureSet].sort(compareNames);
}

function normalizeFeatureSelection(raw: unknown): NormalizedFeatureSelection {
  if (!isRecord(raw)) return invalid();
  const selection = raw as Partial<CargoFeatureSelection>;
  const target = selection.target;
  const features = selection.features;
  const noDefaultFeatures = selection.noDefaultFeatures;
  const allFeatures = selection.allFeatures;

  if (
    !validBoundedString(target, TARGET_LIMIT) ||
    typeof noDefaultFeatures !== 'boolean' ||
    (allFeatures !== undefined && typeof allFeatures !== 'boolean')
  ) {
    return invalid();
  }

  return {
    target,
    features: normalizeFeatureList(features),
    noDefaultFeatures,
    allFeatures: allFeatures ?? false,
  };
}

function extractNodeFeatures(obs: CargoFeatureEdgeObservation): Map<string, readonly string[]> {
  const result = new Map<string, readonly string[]>();
  const resolve = obs.metadata.resolve;
  if (!resolve || !isRecord(resolve)) return result;

  const nodes = resolve.nodes;
  if (!isDenseArray(nodes)) return result;

  for (const node of nodes) {
    if (!isRecord(node)) return invalid();
    const id = node['id'];
    if (typeof id !== 'string') return invalid();
    const rawFeatures = node['features'];
    if (rawFeatures === undefined || rawFeatures === null) continue;
    result.set(id, normalizeFeatureList(rawFeatures));
  }

  return result;
}

function indexObservations(
  side: 'base' | 'head',
  raw: unknown,
  allowedTargets: ReadonlySet<string>,
  diagnostics: CargoTargetFeatureDivergenceDiagnostic[],
): {
  readonly byTarget: Map<string, CargoFeatureEdgeObservation>;
  readonly selections: Map<string, NormalizedFeatureSelection>;
  readonly nodeFeatures: Map<string, Map<string, readonly string[]>>;
  readonly complete: boolean;
} {
  if (!isDenseArray(raw) || raw.length > TARGET_COUNT_LIMIT) {
    return invalid();
  }

  const byTarget = new Map<string, CargoFeatureEdgeObservation>();
  const selections = new Map<string, NormalizedFeatureSelection>();
  const nodeFeatures = new Map<string, Map<string, readonly string[]>>();
  let complete = true;

  for (const entry of raw) {
    if (!isRecord(entry)) return invalid();
    const normalized = normalizeFeatureSelection(entry['selection']);
    const target = normalized.target;

    if (!allowedTargets.has(target)) {
      complete = false;
      diagnostics.push({ code: 'unexpected_target_snapshot', side, target });
      continue;
    }

    if (byTarget.has(target)) {
      complete = false;
      diagnostics.push({ code: 'duplicate_target_snapshot', side, target });
      continue;
    }

    const observation = entry as unknown as CargoFeatureEdgeObservation;
    byTarget.set(target, observation);
    selections.set(target, normalized);
    nodeFeatures.set(target, extractNodeFeatures(observation));
  }

  return { byTarget, selections, nodeFeatures, complete };
}

function sameFeatures(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function featureDiff(source: readonly string[], other: readonly string[]): readonly string[] {
  const otherSet = new Set<string>(other);
  return source.filter((feature) => !otherSet.has(feature));
}

function compareCrossTargetSelections(
  reference: NormalizedFeatureSelection,
  side: 'base' | 'head',
  target: string,
  candidate: NormalizedFeatureSelection,
  diagnostics: CargoTargetFeatureDivergenceDiagnostic[],
): void {
  if (!sameFeatures(reference.features, candidate.features)) {
    diagnostics.push({ code: 'selection_mismatch', side, field: 'features', target });
  }
  if (reference.noDefaultFeatures !== candidate.noDefaultFeatures) {
    diagnostics.push({ code: 'selection_mismatch', side, field: 'noDefaultFeatures', target });
  }
  if (reference.allFeatures !== candidate.allFeatures) {
    diagnostics.push({ code: 'selection_mismatch', side, field: 'allFeatures', target });
  }
}

function groupKey(from: string, to: string, kind: CargoDependencyKind): string {
  return `${from}\0${to}\0${kind}`;
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoTargetFeatureDivergenceDiagnostic[],
): readonly CargoTargetFeatureDivergenceDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoTargetFeatureDivergenceDiagnostic[] = [];

  for (const item of diagnostics) {
    const key = `${item.code}\0${item.side ?? ''}\0${item.target ?? ''}\0${item.field ?? ''}\0${item.canonicalId ?? ''}\0${item.packageId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  return unique.sort(
    (a, b) =>
      compareNames(a.code, b.code) ||
      compareNames(a.side ?? '', b.side ?? '') ||
      compareNames(a.target ?? '', b.target ?? '') ||
      compareNames(a.field ?? '', b.field ?? '') ||
      compareNames(a.canonicalId ?? '', b.canonicalId ?? '') ||
      compareNames(a.packageId ?? '', b.packageId ?? ''),
  );
}

function compareRecordsByEdge(
  a: { readonly from: string; readonly to: string; readonly kind: CargoDependencyKind },
  b: { readonly from: string; readonly to: string; readonly kind: CargoDependencyKind },
): number {
  return compareNames(a.from, b.from) || compareNames(a.to, b.to) || compareNames(a.kind, b.kind);
}

export function detectCargoTargetFeatureDivergence(
  input: CargoTargetFeatureDivergenceInput,
): CargoTargetFeatureDivergenceResult {
  if (!isRecord(input)) return invalid();

  const targets = normalizeTargets(input['targets']);
  const allowedTargets = new Set<string>(targets);
  const diagnostics: CargoTargetFeatureDivergenceDiagnostic[] = [];

  const base = indexObservations('base', input['base'], allowedTargets, diagnostics);
  const head = indexObservations('head', input['head'], allowedTargets, diagnostics);

  let complete = base.complete && head.complete;
  let referenceSelection: NormalizedFeatureSelection | undefined;

  const coverage = new Map<string, DependencyFeatureCoverage>();

  const ensureCoverage = (
    from: string,
    to: string,
    kind: CargoDependencyKind,
  ): DependencyFeatureCoverage => {
    const key = groupKey(from, to, kind);
    const existing = coverage.get(key);
    if (existing) return existing;
    const created: DependencyFeatureCoverage = {
      from,
      to,
      kind,
      baseTargets: new Set<string>(),
      headTargets: new Set<string>(),
      baseFeaturesByTarget: new Map<string, readonly string[]>(),
      headFeaturesByTarget: new Map<string, readonly string[]>(),
    };
    coverage.set(key, created);
    return created;
  };

  for (const target of targets) {
    const baseObs = base.byTarget.get(target);
    const headObs = head.byTarget.get(target);
    const baseSelection = base.selections.get(target);
    const headSelection = head.selections.get(target);

    if (!baseObs) {
      complete = false;
      diagnostics.push({ code: 'missing_target_snapshot', side: 'base', target });
    }
    if (!headObs) {
      complete = false;
      diagnostics.push({ code: 'missing_target_snapshot', side: 'head', target });
    }
    if (!baseObs || !headObs) continue;

    if (referenceSelection === undefined && baseSelection !== undefined) {
      referenceSelection = baseSelection;
    }

    const comparison = compareCargoFeatureEdges({
      base: baseObs,
      head: headObs,
      correspondence: input['correspondence'],
    });

    if (!comparison.complete) {
      complete = false;
    }

    if (comparison.status === 'inconclusive') {
      for (const diag of comparison.diagnostics) {
        diagnostics.push({
          ...diag,
          target,
        });
      }
      continue;
    }

    if (referenceSelection !== undefined && baseSelection !== undefined) {
      compareCrossTargetSelections(referenceSelection, 'base', target, baseSelection, diagnostics);
    }
    if (referenceSelection !== undefined && headSelection !== undefined) {
      compareCrossTargetSelections(referenceSelection, 'head', target, headSelection, diagnostics);
    }

    const baseTargetFeatures = base.nodeFeatures.get(target);
    const headTargetFeatures = head.nodeFeatures.get(target);

    for (const edge of comparison.edges) {
      const entry = ensureCoverage(edge.from, edge.to, edge.kind);
      if (edge.status === 'present_in_both' || edge.status === 'removed') {
        entry.baseTargets.add(target);
        if (edge.basePackageIds && !entry.basePackageIds) {
          entry.basePackageIds = edge.basePackageIds;
        }
      }
      if (
        edge.status === 'present_in_both' ||
        edge.status === 'added' ||
        edge.status === 'newly_enabled_optional'
      ) {
        entry.headTargets.add(target);
        if (edge.headPackageIds && !entry.headPackageIds) {
          entry.headPackageIds = edge.headPackageIds;
        }
      }

      if (edge.status === 'present_in_both' && edge.basePackageIds && edge.headPackageIds) {
        const baseDepFeatures = baseTargetFeatures?.get(edge.basePackageIds.to);
        const headDepFeatures = headTargetFeatures?.get(edge.headPackageIds.to);

        if (baseDepFeatures === undefined) {
          complete = false;
          diagnostics.push({
            code: 'missing_node_features',
            side: 'base',
            target,
            packageId: edge.basePackageIds.to,
          });
        } else {
          entry.baseFeaturesByTarget.set(target, baseDepFeatures);
        }

        if (headDepFeatures === undefined) {
          complete = false;
          diagnostics.push({
            code: 'missing_node_features',
            side: 'head',
            target,
            packageId: edge.headPackageIds.to,
          });
        } else {
          entry.headFeaturesByTarget.set(target, headDepFeatures);
        }
      }
    }
  }

  const finalDiagnostics = sortAndDedupDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0) {
    return {
      adapterVersion: CARGO_TARGET_FEATURE_DIVERGENCE_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete,
      targets,
      diagnostics: finalDiagnostics,
      diverged: [],
      removed: [],
    };
  }

  const diverged: CargoTargetFeatureDivergenceRecord[] = [];
  const removed: CargoTargetFeatureEdgeRemovalRecord[] = [];

  for (const entry of coverage.values()) {
    const baseTargets = [...entry.baseTargets].sort(compareNames);
    const headTargets = [...entry.headTargets].sort(compareNames);
    const retainedTargets = baseTargets.filter((target) => entry.headTargets.has(target));

    if (headTargets.length === 0 && baseTargets.length > 0) {
      removed.push({
        from: entry.from,
        to: entry.to,
        kind: entry.kind,
        baseTargets,
        ...(entry.basePackageIds ? { basePackageIds: entry.basePackageIds } : {}),
      });
      continue;
    }

    if (retainedTargets.length < 2 || !entry.basePackageIds || !entry.headPackageIds) continue;

    const pairs: CargoTargetFeatureDivergencePair[] = [];
    for (let leftIndex = 0; leftIndex < retainedTargets.length; leftIndex++) {
      const leftTarget = retainedTargets[leftIndex];
      if (leftTarget === undefined) continue;
      const baseLeft = entry.baseFeaturesByTarget.get(leftTarget);
      const headLeft = entry.headFeaturesByTarget.get(leftTarget);
      if (baseLeft === undefined || headLeft === undefined) continue;

      for (let rightIndex = leftIndex + 1; rightIndex < retainedTargets.length; rightIndex++) {
        const rightTarget = retainedTargets[rightIndex];
        if (rightTarget === undefined) continue;
        const baseRight = entry.baseFeaturesByTarget.get(rightTarget);
        const headRight = entry.headFeaturesByTarget.get(rightTarget);
        if (baseRight === undefined || headRight === undefined) continue;

        if (!sameFeatures(baseLeft, baseRight)) continue;
        if (sameFeatures(headLeft, headRight)) continue;

        pairs.push({
          leftTarget,
          rightTarget,
          baseSharedFeatures: baseLeft,
          headLeftFeatures: headLeft,
          headRightFeatures: headRight,
          headLeftOnlyFeatures: featureDiff(headLeft, headRight),
          headRightOnlyFeatures: featureDiff(headRight, headLeft),
        });
      }
    }

    if (pairs.length > 0) {
      diverged.push({
        from: entry.from,
        to: entry.to,
        kind: entry.kind,
        retainedTargets,
        basePackageIds: entry.basePackageIds,
        headPackageIds: entry.headPackageIds,
        pairs,
      });
    }
  }

  diverged.sort(compareRecordsByEdge);
  removed.sort(compareRecordsByEdge);

  return {
    adapterVersion: CARGO_TARGET_FEATURE_DIVERGENCE_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    targets,
    diagnostics: [],
    diverged,
    removed,
  };
}
