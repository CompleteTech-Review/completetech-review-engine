import {
  normalizeDependencyCruiserInventory,
  type DependencyCruiserReportInput,
} from './dependency-cruiser-inventory.js';
import { compareImportCycles, type ImportModule } from './import-cycle-delta.js';
import {
  compareImportExtractorAgreement,
  type ImportExtractorAgreement,
  type ImportExtractorName,
  type ImportExtractorUnavailableReason,
} from './import-extractor-agreement.js';
import { normalizeMadgeImportGraph, type MadgeImportSnapshotInput } from './madge-import-graph.js';

/** Joins offline extractor agreement with cycle comparison over the shared directed edge graph. */
export const IMPORT_AGREEMENT_CYCLE_WITNESS_VERSION = '1.0.0';
const MODULE_LIMIT = 1000;

export type ImportAgreementRevisionUnavailableReason = ImportExtractorUnavailableReason;

export type ImportAgreementCycleStatus = 'agreed' | 'disagreed' | 'unavailable';

export interface ImportAgreementRevisionInput {
  /** Caller-bound full Git object ID for both extracted snapshots in this revision. */
  readonly revision: string;
  /** Exact repository-relative file scope selected by the caller for this revision. */
  readonly fileScope: readonly string[];
  readonly dependencyCruiser: DependencyCruiserReportInput;
  readonly madge: MadgeImportSnapshotInput;
}

export interface ImportAgreementCycleWitnessInput {
  readonly base: ImportAgreementRevisionInput;
  readonly head: ImportAgreementRevisionInput;
}

export interface ImportAgreementRevisionDiagnostic {
  readonly revision: string;
  readonly available: boolean;
  readonly fileScope: readonly string[];
  readonly unavailableReasons: readonly ImportAgreementRevisionUnavailableReason[];
  readonly hasDisagreement: boolean;
  readonly missingModules: readonly {
    readonly module: string;
    readonly missingFrom: ImportExtractorName;
  }[];
  readonly missingEdges: readonly {
    readonly source: string;
    readonly target: string;
    readonly missingFrom: ImportExtractorName;
  }[];
}

export interface AgreedNewImportCycle {
  readonly status: 'new';
  readonly modules: readonly string[];
  readonly witness: readonly string[];
}

export interface AgreedExistingImportCycle {
  readonly status: 'existing';
  readonly modules: readonly string[];
  readonly witness: readonly string[];
}

export interface DisagreedImportCycle {
  readonly extractor: ImportExtractorName;
  readonly modules: readonly string[];
  readonly witness: readonly string[];
}

export interface ImportAgreementCycleWitnessResult {
  readonly adapterVersion: typeof IMPORT_AGREEMENT_CYCLE_WITNESS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly sources: readonly ['dependency_cruiser', 'madge'];
  readonly available: boolean;
  readonly status: ImportAgreementCycleStatus;
  readonly base: ImportAgreementRevisionDiagnostic;
  readonly head: ImportAgreementRevisionDiagnostic;
  readonly newCycles: readonly AgreedNewImportCycle[];
  readonly existingCycles: readonly AgreedExistingImportCycle[];
  readonly extractorOnlyNewCycles: readonly DisagreedImportCycle[];
}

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

function invalidInput(cause?: unknown): never {
  throw cause === undefined
    ? new Error('invalid import agreement cycle witness input')
    : new Error('invalid import agreement cycle witness input', { cause });
}

function evaluateRevisionAgreement(input: ImportAgreementRevisionInput): ImportExtractorAgreement {
  if (!isRecord(input) || !isDenseArray(input.fileScope) || input.fileScope.length > MODULE_LIMIT) {
    invalidInput();
  }
  try {
    return compareImportExtractorAgreement(input);
  } catch (error) {
    invalidInput(error);
  }
}

function toDiagnostic(agreement: ImportExtractorAgreement): ImportAgreementRevisionDiagnostic {
  const hasDisagreement =
    agreement.available &&
    (agreement.missingModules.length > 0 || agreement.missingEdges.length > 0);
  return {
    revision: agreement.revision,
    available: agreement.available,
    fileScope: agreement.fileScope,
    unavailableReasons: agreement.unavailableReasons,
    hasDisagreement,
    missingModules: agreement.missingModules,
    missingEdges: agreement.missingEdges,
  };
}

function toEdgeMap(modules: readonly ImportModule[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const entry of modules) {
    map.set(entry.module, new Set(entry.imports));
  }
  return map;
}

function padToScope(
  scope: readonly string[],
  edgeMap: ReadonlyMap<string, ReadonlySet<string>>,
): ImportModule[] {
  return scope.map((module) => ({
    module,
    imports: [...(edgeMap.get(module) ?? [])].sort(compareNames),
  }));
}

function intersectGraphs(
  scope: readonly string[],
  cruiserEdges: ReadonlyMap<string, ReadonlySet<string>>,
  madgeEdges: ReadonlyMap<string, ReadonlySet<string>>,
): ImportModule[] {
  return scope.map((module) => {
    const left = cruiserEdges.get(module);
    const right = madgeEdges.get(module);
    if (!left || !right) return { module, imports: [] };
    const shared: string[] = [];
    for (const target of left) {
      if (right.has(target)) shared.push(target);
    }
    return { module, imports: shared.sort(compareNames) };
  });
}

function normalizeAvailableRevision(
  input: ImportAgreementRevisionInput,
  scope: readonly string[],
): {
  readonly cruiser: ImportModule[];
  readonly madge: ImportModule[];
  readonly intersection: ImportModule[];
} {
  const cruiserNormalized = normalizeDependencyCruiserInventory(input.dependencyCruiser);
  const madgeNormalized = normalizeMadgeImportGraph(input.madge);
  const cruiserEdges = toEdgeMap(cruiserNormalized.modules);
  const madgeEdges = toEdgeMap(madgeNormalized.modules);
  return {
    cruiser: padToScope(scope, cruiserEdges),
    madge: padToScope(scope, madgeEdges),
    intersection: intersectGraphs(scope, cruiserEdges, madgeEdges),
  };
}

const componentKey = (modules: readonly string[]): string => modules.join('\0');

/**
 * Compares newly introduced import cycles supported by both dependency-cruiser and Madge.
 *
 * Cycles are computed on the intersection of directed edges within each revision's validated
 * file scope so matching component membership alone never produces false agreement.
 */
export function compareImportAgreementCycles(
  input: ImportAgreementCycleWitnessInput,
): ImportAgreementCycleWitnessResult {
  if (!isRecord(input)) invalidInput();

  const baseAgreement = evaluateRevisionAgreement(input.base);
  const headAgreement = evaluateRevisionAgreement(input.head);
  const baseDiagnostic = toDiagnostic(baseAgreement);
  const headDiagnostic = toDiagnostic(headAgreement);

  if (!baseAgreement.available || !headAgreement.available) {
    return {
      adapterVersion: IMPORT_AGREEMENT_CYCLE_WITNESS_VERSION,
      evidenceCeiling: 'static_tool',
      sources: ['dependency_cruiser', 'madge'],
      available: false,
      status: 'unavailable',
      base: baseDiagnostic,
      head: headDiagnostic,
      newCycles: [],
      existingCycles: [],
      extractorOnlyNewCycles: [],
    };
  }

  const baseGraphs = normalizeAvailableRevision(input.base, baseAgreement.fileScope);
  const headGraphs = normalizeAvailableRevision(input.head, headAgreement.fileScope);

  const intersectionResult = compareImportCycles({
    base: baseGraphs.intersection,
    head: headGraphs.intersection,
  });

  const newCycles: AgreedNewImportCycle[] = [];
  const existingCycles: AgreedExistingImportCycle[] = [];
  const agreedNewComponents = new Set<string>();

  for (const cycle of intersectionResult.cycles) {
    if (cycle.status === 'new') {
      agreedNewComponents.add(componentKey(cycle.modules));
      newCycles.push({ status: 'new', modules: cycle.modules, witness: cycle.witness });
    } else {
      existingCycles.push({ status: 'existing', modules: cycle.modules, witness: cycle.witness });
    }
  }

  const extractorOnlyNewCycles: DisagreedImportCycle[] = [];
  const collectExtractorOnly = (
    extractor: ImportExtractorName,
    baseModules: readonly ImportModule[],
    headModules: readonly ImportModule[],
  ): void => {
    const comparison = compareImportCycles({ base: baseModules, head: headModules });
    for (const cycle of comparison.cycles) {
      if (cycle.status !== 'new') continue;
      if (agreedNewComponents.has(componentKey(cycle.modules))) continue;
      extractorOnlyNewCycles.push({
        extractor,
        modules: cycle.modules,
        witness: cycle.witness,
      });
    }
  };

  collectExtractorOnly('dependency_cruiser', baseGraphs.cruiser, headGraphs.cruiser);
  collectExtractorOnly('madge', baseGraphs.madge, headGraphs.madge);
  extractorOnlyNewCycles.sort(
    (left, right) =>
      compareNames(componentKey(left.modules), componentKey(right.modules)) ||
      compareNames(left.extractor, right.extractor),
  );

  const status: ImportAgreementCycleStatus =
    baseDiagnostic.hasDisagreement || headDiagnostic.hasDisagreement ? 'disagreed' : 'agreed';

  return {
    adapterVersion: IMPORT_AGREEMENT_CYCLE_WITNESS_VERSION,
    evidenceCeiling: 'static_tool',
    sources: ['dependency_cruiser', 'madge'],
    available: true,
    status,
    base: baseDiagnostic,
    head: headDiagnostic,
    newCycles,
    existingCycles,
    extractorOnlyNewCycles,
  };
}
