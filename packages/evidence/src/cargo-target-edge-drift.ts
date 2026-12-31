import {
  compareCargoFeatureEdges,
  type CargoDependencyKind,
  type CargoFeatureEdgeDiagnosticCode,
  type CargoFeatureEdgeObservation,
  type CargoFeatureSelection,
  type CargoPackageCorrespondence,
} from './cargo-feature-edges.js';

/**
 * Identifies retained Cargo dependencies whose target coverage shrinks across
 * an explicit common set of target triples by reusing compareCargoFeatureEdges.
 * Never evaluates cfg expressions, invokes Cargo, reads the filesystem, or
 * mutates input data.
 */
export const CARGO_TARGET_EDGE_DRIFT_VERSION = '1.0.0';

const TARGET_COUNT_LIMIT = 32;
const TARGET_LIMIT = 256;
const FEATURE_LIMIT = 256;
const FEATURE_NAME_LIMIT = 128;

export interface CargoTargetEdgeDriftInput {
  readonly targets: readonly string[];
  readonly base: readonly CargoFeatureEdgeObservation[];
  readonly head: readonly CargoFeatureEdgeObservation[];
  readonly correspondence: readonly CargoPackageCorrespondence[];
}

export type CargoTargetEdgeDriftDiagnosticCode =
  | CargoFeatureEdgeDiagnosticCode
  | 'missing_target_snapshot'
  | 'duplicate_target_snapshot'
  | 'unexpected_target_snapshot';

export interface CargoTargetEdgeDriftDiagnostic {
  readonly code: CargoTargetEdgeDriftDiagnosticCode;
  readonly side?: 'base' | 'head';
  readonly target?: string;
  readonly canonicalId?: string;
  readonly packageId?: string;
  readonly field?: 'target' | 'features' | 'noDefaultFeatures' | 'allFeatures';
}

export interface CargoTargetEdgeDriftRecord {
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly baseTargets: readonly string[];
  readonly headTargets: readonly string[];
  readonly retainedTargets: readonly string[];
  readonly lostTargets: readonly string[];
  readonly gainedTargets: readonly string[];
  readonly basePackageIds?: { readonly from: string; readonly to: string };
  readonly headPackageIds?: { readonly from: string; readonly to: string };
}

export interface CargoTargetEdgeDriftResult {
  readonly adapterVersion: typeof CARGO_TARGET_EDGE_DRIFT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: 'static_tool' | null;
  readonly status: 'compared' | 'inconclusive';
  readonly complete: boolean;
  readonly targets: readonly string[];
  readonly diagnostics: readonly CargoTargetEdgeDriftDiagnostic[];
  readonly shrunk: readonly CargoTargetEdgeDriftRecord[];
  readonly removed: readonly CargoTargetEdgeDriftRecord[];
}

interface NormalizedFeatureSelection {
  readonly target: string;
  readonly features: readonly string[];
  readonly noDefaultFeatures: boolean;
  readonly allFeatures: boolean;
}

interface EdgeCoverage {
  readonly from: string;
  readonly to: string;
  readonly kind: CargoDependencyKind;
  readonly baseTargets: Set<string>;
  readonly headTargets: Set<string>;
  basePackageIds?: { readonly from: string; readonly to: string };
  headPackageIds?: { readonly from: string; readonly to: string };
}

const invalid = (): never => {
  throw new Error('invalid cargo target edge drift input');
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
  diagnostics: CargoTargetEdgeDriftDiagnostic[],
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
  diagnostics: CargoTargetEdgeDriftDiagnostic[],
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
  diagnostics: readonly CargoTargetEdgeDriftDiagnostic[],
): readonly CargoTargetEdgeDriftDiagnostic[] {
  const seen = new Set<string>();
  const unique: CargoTargetEdgeDriftDiagnostic[] = [];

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

function compareDriftRecords(a: CargoTargetEdgeDriftRecord, b: CargoTargetEdgeDriftRecord): number {
  return compareNames(a.from, b.from) || compareNames(a.to, b.to) || compareNames(a.kind, b.kind);
}

export function detectCargoTargetEdgeDrift(
  input: CargoTargetEdgeDriftInput,
): CargoTargetEdgeDriftResult {
  if (!isRecord(input)) return invalid();

  const targets = normalizeTargets(input['targets']);
  const allowedTargets = new Set<string>(targets);
  const diagnostics: CargoTargetEdgeDriftDiagnostic[] = [];

  const base = indexObservations('base', input['base'], allowedTargets, diagnostics);
  const head = indexObservations('head', input['head'], allowedTargets, diagnostics);

  let complete = base.complete && head.complete;
  let referenceSelection: NormalizedFeatureSelection | undefined;

  const coverage = new Map<string, EdgeCoverage>();

  const ensureCoverage = (from: string, to: string, kind: CargoDependencyKind): EdgeCoverage => {
    const key = groupKey(from, to, kind);
    const existing = coverage.get(key);
    if (existing) return existing;
    const created: EdgeCoverage = {
      from,
      to,
      kind,
      baseTargets: new Set<string>(),
      headTargets: new Set<string>(),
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
    }
  }

  const finalDiagnostics = sortAndDedupDiagnostics(diagnostics);
  if (finalDiagnostics.length > 0) {
    return {
      adapterVersion: CARGO_TARGET_EDGE_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: null,
      status: 'inconclusive',
      complete,
      targets,
      diagnostics: finalDiagnostics,
      shrunk: [],
      removed: [],
    };
  }

  const shrunk: CargoTargetEdgeDriftRecord[] = [];
  const removed: CargoTargetEdgeDriftRecord[] = [];

  for (const entry of coverage.values()) {
    const baseTargets = [...entry.baseTargets].sort(compareNames);
    const headTargets = [...entry.headTargets].sort(compareNames);
    const retainedTargets = baseTargets.filter((target) => entry.headTargets.has(target));
    const lostTargets = baseTargets.filter((target) => !entry.headTargets.has(target));
    const gainedTargets = headTargets.filter((target) => !entry.baseTargets.has(target));

    if (lostTargets.length === 0) continue;

    const record: CargoTargetEdgeDriftRecord = {
      from: entry.from,
      to: entry.to,
      kind: entry.kind,
      baseTargets,
      headTargets,
      retainedTargets,
      lostTargets,
      gainedTargets,
      ...(entry.basePackageIds ? { basePackageIds: entry.basePackageIds } : {}),
      ...(entry.headPackageIds ? { headPackageIds: entry.headPackageIds } : {}),
    };

    if (headTargets.length > 0) {
      shrunk.push(record);
    } else {
      removed.push(record);
    }
  }

  shrunk.sort(compareDriftRecords);
  removed.sort(compareDriftRecords);

  return {
    adapterVersion: CARGO_TARGET_EDGE_DRIFT_VERSION,
    evidenceCeiling: 'static_tool',
    evidenceLevel: 'static_tool',
    status: 'compared',
    complete: true,
    targets,
    diagnostics: [],
    shrunk,
    removed,
  };
}
