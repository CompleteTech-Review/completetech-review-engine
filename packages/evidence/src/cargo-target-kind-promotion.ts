import {
  compareCargoFeatureEdges,
  type CargoDependencyKind,
  type CargoFeatureEdgeDiagnosticCode,
  type CargoFeatureEdgeObservation,
  type CargoFeatureSelection,
  type CargoPackageCorrespondence,
} from './cargo-feature-edges.js';

/**
 * Identifies target-specific Cargo build or dev dependencies that become
 * normal dependencies on only a subset of previously observed target triples
 * by reusing compareCargoFeatureEdges.
 * Never evaluates cfg expressions, invokes Cargo, reads the filesystem, or
 * mutates input data.
 */
export const CARGO_TARGET_KIND_PROMOTION_VERSION = '1.0.0';

const TARGET_COUNT_LIMIT = 32;
const TARGET_LIMIT = 256;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;
const OUTPUT_RECORD_LIMIT = 1000;

export interface CargoTargetKindPromotionInput {
  readonly targets: readonly string[];
  readonly base: readonly CargoFeatureEdgeObservation[];
  readonly head: readonly CargoFeatureEdgeObservation[];
  readonly correspondence: readonly CargoPackageCorrespondence[];
}

export type CargoTargetKindPromotionDiagnosticCode =
  | CargoFeatureEdgeDiagnosticCode
  | 'missing_target_snapshot'
  | 'duplicate_target_snapshot'
  | 'unexpected_target_snapshot'
  | 'output_limit_exceeded';

export interface CargoTargetKindPromotionDiagnostic {
  readonly code: CargoTargetKindPromotionDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly target?: string;
  readonly canonicalId?: string;
  readonly packageId?: string;
  readonly field?: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures';
}

export interface CargoTargetKindPromotionTargetDetail {
  readonly target: string;
  readonly baseKinds: readonly CargoDependencyKind[];
  readonly headKinds: readonly CargoDependencyKind[];
}

export interface CargoTargetKindPromotionRecord {
  readonly from: string;
  readonly to: string;
  readonly affectedTargets: readonly string[];
  readonly unchangedTargets: readonly string[];
  readonly removedTargets: readonly string[];
  readonly alreadyNormalTargets: readonly string[];
  readonly baseTargets: readonly string[];
  readonly targetDetails: readonly CargoTargetKindPromotionTargetDetail[];
  readonly basePackageIds?: { readonly from: string; readonly to: string };
  readonly headPackageIds?: { readonly from: string; readonly to: string };
}

export interface CargoTargetKindPromotionResult {
  readonly adapterVersion: typeof CARGO_TARGET_KIND_PROMOTION_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly targets: readonly string[];
  readonly diagnostics: readonly CargoTargetKindPromotionDiagnostic[];
  readonly promoted: readonly CargoTargetKindPromotionRecord[];
}

interface NormalizedFeatureSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

interface TargetKindSets {
  readonly baseKinds: Set<CargoDependencyKind>;
  readonly headKinds: Set<CargoDependencyKind>;
}

interface EdgeKindHistory {
  readonly from: string;
  readonly to: string;
  readonly byTarget: Map<string, TargetKindSets>;
  basePackageIds?: { readonly from: string; readonly to: string };
  headPackageIds?: { readonly from: string; readonly to: string };
}

const invalid = (): never => {
  throw new Error('invalid cargo target kind promotion input');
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

function normalizeFeatureSelection(raw: unknown): NormalizedFeatureSelection {
  if (!isRecord(raw)) return invalid();
  const selection = raw as Partial<CargoFeatureSelection>;
  const target = selection.target;
  const features = selection.features;
  const noDefaultFeatures = selection.noDefaultFeatures;
  const allFeatures = selection.allFeatures;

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

function indexObservations(
  side: 'base' | 'head',
  raw: unknown,
  allowedTargets: ReadonlySet<string>,
  diagnostics: CargoTargetKindPromotionDiagnostic[],
): {
  readonly byTarget: Map<string, CargoFeatureEdgeObservation>;
  readonly selections: Map<string, NormalizedFeatureSelection>;
  readonly complete: boolean;
} {
  if (!isDenseArray(raw) || raw.length > TARGET_COUNT_LIMIT) {
    return invalid();
  }

  const byTarget = new Map<string, CargoFeatureEdgeObservation>();
  const selections = new Map<string, NormalizedFeatureSelection>();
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

    byTarget.set(target, entry as unknown as CargoFeatureEdgeObservation);
    selections.set(target, normalized);
  }

  return { byTarget, selections, complete };
}

function sameFeatures(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function compareCrossTargetSelections(
  reference: NormalizedFeatureSelection,
  side: 'base' | 'head',
  target: string,
  candidate: NormalizedFeatureSelection,
  diagnostics: CargoTargetKindPromotionDiagnostic[],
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

function edgePairKey(from: string, to: string): string {
  return `${from}\0${to}`;
}

function sortKinds(kinds: ReadonlySet<CargoDependencyKind>): readonly CargoDependencyKind[] {
  return [...kinds].sort(compareNames);
}

function sortAndDedupDiagnostics(
  diagnostics: readonly CargoTargetKindPromotionDiagnostic[],
): readonly CargoTargetKindPromotionDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoTargetKindPromotionDiagnostic[] = [];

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

function comparePromotionRecords(
  a: CargoTargetKindPromotionRecord,
  b: CargoTargetKindPromotionRecord,
): number {
  return compareNames(a.from, b.from) || compareNames(a.to, b.to);
}

export function detectCargoTargetKindPromotion(
  input: CargoTargetKindPromotionInput,
): CargoTargetKindPromotionResult {
  if (!isRecord(input)) return invalid();

  const targets = normalizeTargets(input['targets']);
  const allowedTargets = new Set<string>(targets);
  const diagnostics: CargoTargetKindPromotionDiagnostic[] = [];

  const base = indexObservations('base', input['base'], allowedTargets, diagnostics);
  const head = indexObservations('head', input['head'], allowedTargets, diagnostics);

  let complete = base.complete && head.complete;
  let referenceSelection: NormalizedFeatureSelection | undefined;

  const history = new Map<string, EdgeKindHistory>();

  const ensureTargetKinds = (
    from: string,
    to: string,
    target: string,
  ): {
    edge: EdgeKindHistory;
    kinds: TargetKindSets;
  } => {
    const key = edgePairKey(from, to);
    let edge = history.get(key);
    if (!edge) {
      edge = {
        from,
        to,
        byTarget: new Map<string, TargetKindSets>(),
      };
      history.set(key, edge);
    }
    let kinds = edge.byTarget.get(target);
    if (!kinds) {
      kinds = {
        baseKinds: new Set<CargoDependencyKind>(),
        headKinds: new Set<CargoDependencyKind>(),
      };
      edge.byTarget.set(target, kinds);
    }
    return { edge, kinds };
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

    for (const edge of comparison.edges) {
      const { edge: entry, kinds } = ensureTargetKinds(edge.from, edge.to, target);
      if (edge.status === 'present_in_both' || edge.status === 'removed') {
        kinds.baseKinds.add(edge.kind);
        if (edge.basePackageIds && !entry.basePackageIds) {
          entry.basePackageIds = edge.basePackageIds;
        }
      }
      if (
        edge.status === 'present_in_both' ||
        edge.status === 'added' ||
        edge.status === 'newly_enabled_optional'
      ) {
        kinds.headKinds.add(edge.kind);
        if (edge.headPackageIds && !entry.headPackageIds) {
          entry.headPackageIds = edge.headPackageIds;
        }
      }
    }
  }

  const finalDiagnostics = sortAndDedupDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0) {
    return {
      adapterVersion: CARGO_TARGET_KIND_PROMOTION_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete,
      targets,
      diagnostics: finalDiagnostics,
      promoted: [],
    };
  }

  const promoted: CargoTargetKindPromotionRecord[] = [];

  for (const entry of history.values()) {
    const affectedTargets: string[] = [];
    const unchangedTargets: string[] = [];
    const removedTargets: string[] = [];
    const alreadyNormalTargets: string[] = [];
    const baseTargets: string[] = [];
    const targetDetails: CargoTargetKindPromotionTargetDetail[] = [];

    for (const target of targets) {
      const kinds = entry.byTarget.get(target);
      if (!kinds) continue;

      if (kinds.baseKinds.size > 0) {
        baseTargets.push(target);
      }

      const baseHadNormal = kinds.baseKinds.has('normal');
      const baseHadNonNormal = kinds.baseKinds.has('build') || kinds.baseKinds.has('dev');
      const headHasNormal = kinds.headKinds.has('normal');
      const headHasNonNormal = kinds.headKinds.has('build') || kinds.headKinds.has('dev');

      if (baseHadNormal) {
        alreadyNormalTargets.push(target);
      } else if (baseHadNonNormal) {
        if (headHasNormal) {
          affectedTargets.push(target);
        } else if (headHasNonNormal) {
          unchangedTargets.push(target);
        } else {
          removedTargets.push(target);
        }
      }

      targetDetails.push({
        target,
        baseKinds: sortKinds(kinds.baseKinds),
        headKinds: sortKinds(kinds.headKinds),
      });
    }

    const previousNonNormalCount =
      affectedTargets.length + unchangedTargets.length + removedTargets.length;
    if (affectedTargets.length === 0 || affectedTargets.length >= previousNonNormalCount) {
      continue;
    }

    promoted.push({
      from: entry.from,
      to: entry.to,
      affectedTargets,
      unchangedTargets,
      removedTargets,
      alreadyNormalTargets,
      baseTargets,
      targetDetails,
      ...(entry.basePackageIds ? { basePackageIds: entry.basePackageIds } : {}),
      ...(entry.headPackageIds ? { headPackageIds: entry.headPackageIds } : {}),
    });
  }

  promoted.sort(comparePromotionRecords);

  if (promoted.length > OUTPUT_RECORD_LIMIT) {
    return {
      adapterVersion: CARGO_TARGET_KIND_PROMOTION_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete: true,
      targets,
      diagnostics: [{ code: 'output_limit_exceeded' }],
      promoted: [],
    };
  }

  return {
    adapterVersion: CARGO_TARGET_KIND_PROMOTION_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    targets,
    diagnostics: [],
    promoted,
  };
}
