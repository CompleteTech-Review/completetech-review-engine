import {
  normalizeDependencyCruiserInventory,
  type DependencyCruiserReportInput,
} from './dependency-cruiser-inventory.js';
import { compareImportCycles, type ImportModule } from './import-cycle-delta.js';
import { normalizeMadgeImportGraph, type MadgeImportSnapshotInput } from './madge-import-graph.js';

export const IMPORT_EXTRACTOR_AGREEMENT_VERSION = '1.0.0';

export type ImportExtractorName = 'dependency_cruiser' | 'madge';
export type ImportExtractorUnavailableReason =
  | 'dependency_cruiser_extraction_incomplete'
  | 'dependency_cruiser_missing_report_module'
  | 'dependency_cruiser_unresolved_local_dependency'
  | 'dependency_cruiser_local_target_not_in_repository'
  | 'madge_incomplete'
  | 'madge_unresolved_local_dependency'
  | 'revision_mismatch'
  | 'file_scope_mismatch';

export interface ImportExtractorAgreementInput {
  /** Caller-bound full Git object ID for both extracted snapshots. */
  readonly revision: string;
  /** Exact repository-relative file scope selected by the caller. */
  readonly fileScope: readonly string[];
  readonly dependencyCruiser: DependencyCruiserReportInput;
  readonly madge: MadgeImportSnapshotInput;
}

export interface ImportExtractorAgreement {
  readonly adapterVersion: typeof IMPORT_EXTRACTOR_AGREEMENT_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly available: boolean;
  readonly revision: string;
  readonly sources: readonly ['dependency_cruiser', 'madge'];
  readonly fileScope: readonly string[];
  readonly unavailableReasons: readonly ImportExtractorUnavailableReason[];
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

const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const validRevision = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(value);
const validPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

function unavailable(
  input: ImportExtractorAgreementInput,
  reasons: ImportExtractorUnavailableReason[],
): ImportExtractorAgreement {
  return {
    adapterVersion: IMPORT_EXTRACTOR_AGREEMENT_VERSION,
    evidenceCeiling: 'static_tool',
    available: false,
    revision: input.revision,
    sources: ['dependency_cruiser', 'madge'],
    fileScope: [...input.fileScope].sort(compareNames),
    unavailableReasons: [...new Set(reasons)],
    missingModules: [],
    missingEdges: [],
  };
}

function edgeSet(modules: readonly ImportModule[]): Set<string> {
  return new Set(
    modules.flatMap(({ module, imports }) => imports.map((target) => `${module}\0${target}`)),
  );
}

/** Compares decoded extractor projections only after caller-bound revision and scope checks. */
export function compareImportExtractorAgreement(
  input: ImportExtractorAgreementInput,
): ImportExtractorAgreement {
  if (
    !input ||
    typeof input !== 'object' ||
    !validRevision(input.revision) ||
    !Array.isArray(input.fileScope) ||
    input.fileScope.length > 1000 ||
    input.fileScope.some((file) => !validPath(file)) ||
    new Set(input.fileScope).size !== input.fileScope.length
  )
    throw new Error('invalid import extractor agreement');

  const reasons: ImportExtractorUnavailableReason[] = [];
  if (input.madge?.revision !== input.revision) reasons.push('revision_mismatch');
  if (input.madge?.complete !== true) reasons.push('madge_incomplete');

  let cruiser;
  try {
    cruiser = normalizeDependencyCruiserInventory(input.dependencyCruiser);
    for (const reason of cruiser.incompleteReasons)
      reasons.push(`dependency_cruiser_${reason}` as ImportExtractorUnavailableReason);
  } catch (error) {
    throw new Error('invalid import extractor agreement', { cause: error });
  }

  let madge;
  if (input.madge?.complete === true && input.madge?.revision === input.revision) {
    try {
      madge = normalizeMadgeImportGraph(input.madge);
    } catch (error) {
      if (error instanceof Error && error.message === 'incomplete Madge import graph')
        reasons.push('madge_unresolved_local_dependency');
      else throw new Error('invalid import extractor agreement', { cause: error });
    }
  }

  const scope = [...input.fileScope].sort(compareNames);
  const cruiserScope = [...input.dependencyCruiser.repositoryFiles].sort(compareNames);
  if (
    cruiserScope.length !== scope.length ||
    cruiserScope.some((file, index) => file !== scope[index])
  )
    reasons.push('file_scope_mismatch');
  if (madge && madge.modules.some(({ module }) => !input.fileScope.includes(module)))
    reasons.push('file_scope_mismatch');
  if (reasons.length || !madge)
    return unavailable(input, reasons.length ? reasons : ['madge_incomplete']);

  const cruiserModules = new Set(cruiser.modules.map(({ module }) => module));
  const madgeModules = new Set(madge.modules.map(({ module }) => module));
  const missingModules = [
    ...[...madgeModules]
      .filter((module) => !cruiserModules.has(module))
      .map((module) => ({ module, missingFrom: 'dependency_cruiser' as const })),
    ...[...cruiserModules]
      .filter((module) => !madgeModules.has(module))
      .map((module) => ({ module, missingFrom: 'madge' as const })),
  ].sort((a, b) => compareNames(a.module, b.module) || compareNames(a.missingFrom, b.missingFrom));
  const cruiserEdges = edgeSet(cruiser.modules);
  const madgeEdges = edgeSet(madge.modules);
  const missingEdges = [
    ...[...madgeEdges]
      .filter((edge) => !cruiserEdges.has(edge))
      .map((edge) => {
        const [source, target] = edge.split('\0');
        return { source: source!, target: target!, missingFrom: 'dependency_cruiser' as const };
      }),
    ...[...cruiserEdges]
      .filter((edge) => !madgeEdges.has(edge))
      .map((edge) => {
        const [source, target] = edge.split('\0');
        return { source: source!, target: target!, missingFrom: 'madge' as const };
      }),
  ].sort(
    (a, b) =>
      compareNames(a.source, b.source) ||
      compareNames(a.target, b.target) ||
      compareNames(a.missingFrom, b.missingFrom),
  );
  return {
    adapterVersion: IMPORT_EXTRACTOR_AGREEMENT_VERSION,
    evidenceCeiling: 'static_tool',
    available: true,
    revision: input.revision,
    sources: ['dependency_cruiser', 'madge'],
    fileScope: scope,
    unavailableReasons: [],
    missingModules,
    missingEdges,
  };
}

/** Test oracle for equivalent complete examples; comparison remains delegated to the existing cycle algorithm. */
export function compareEquivalentImportExtractorCycles(
  base: readonly ImportModule[],
  head: readonly ImportModule[],
) {
  return compareImportCycles({ base, head });
}
