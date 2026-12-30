import {
  compareImportCycles,
  type IMPORT_CYCLE_DELTA_VERSION,
  type ImportCycle,
  type ImportModule,
} from './import-cycle-delta.js';

/**
 * Projects bounded, caller-extracted tree-sitter import sites into complete
 * `ImportModule` graphs for `compareImportCycles`.
 *
 * This offline adapter never parses source code, executes tree-sitter grammars,
 * reads the filesystem, or claims sandbox execution.
 */
export const TREE_SITTER_IMPORT_INVENTORY_VERSION = '1.0.0';

const MODULE_LIMIT = 1000;
const IMPORT_SITE_LIMIT = 10000;
const STRING_LIMIT = 512;
const REVISION_LIMIT = 128;
const MAX_LINE = 1_000_000;
const MAX_COLUMN = 1_000_000;

export interface TreeSitterSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}

export type TreeSitterImportResolution =
  | { readonly kind: 'internal'; readonly target: string }
  | { readonly kind: 'external'; readonly specifier?: string }
  | { readonly kind: 'unresolved_dynamic'; readonly specifier?: string }
  | { readonly kind: 'ambiguous'; readonly candidates?: readonly string[] };

export interface TreeSitterImportSite {
  readonly module: string;
  readonly location: TreeSitterSourceLocation;
  readonly resolution: TreeSitterImportResolution;
}

export interface TreeSitterImportInventoryInput {
  readonly revision: string;
  readonly modules: readonly string[];
  readonly imports: readonly TreeSitterImportSite[];
  readonly extractionComplete: boolean;
  readonly trusted?: boolean;
  readonly pinned?: boolean;
}

export type TreeSitterImportIncompleteReason =
  | 'extraction_incomplete'
  | 'unknown_source_module'
  | 'missing_internal_target'
  | 'unresolved_dynamic_import'
  | 'ambiguous_target';

export interface TreeSitterImportGraphResult {
  readonly adapterVersion: typeof TREE_SITTER_IMPORT_INVENTORY_VERSION;
  readonly revision: string;
  readonly evidenceCeiling: 'static_tool';
  readonly trustedPinned: boolean;
  readonly complete: boolean;
  readonly incompleteReasons: readonly TreeSitterImportIncompleteReason[];
  readonly moduleCount: number;
  readonly collapsedEdgeCount: number;
  readonly excludedExternalCount: number;
  readonly modules: readonly ImportModule[];
}

export type TreeSitterImportCycleComparison =
  | {
      readonly adapterVersion: typeof TREE_SITTER_IMPORT_INVENTORY_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly trustedPinned: boolean;
      readonly status: 'compared';
      readonly baseRevision: string;
      readonly headRevision: string;
      readonly validatorVersion: typeof IMPORT_CYCLE_DELTA_VERSION;
      readonly cycles: readonly ImportCycle[];
    }
  | {
      readonly adapterVersion: typeof TREE_SITTER_IMPORT_INVENTORY_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly trustedPinned: boolean;
      readonly status: 'incomplete';
      readonly baseRevision: string;
      readonly headRevision: string;
      readonly baseIncompleteReasons: readonly TreeSitterImportIncompleteReason[];
      readonly headIncompleteReasons: readonly TreeSitterImportIncompleteReason[];
      readonly cycles: null;
    };

const INCOMPLETE_REASON_ORDER: readonly TreeSitterImportIncompleteReason[] = [
  'extraction_incomplete',
  'unknown_source_module',
  'missing_internal_target',
  'unresolved_dynamic_import',
  'ambiguous_target',
];

const invalid = (): never => {
  throw new Error('invalid tree-sitter import inventory input');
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

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= STRING_LIMIT &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validRevision(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= REVISION_LIMIT &&
    /^[A-Za-z0-9_./:-]+$/.test(value)
  );
}

function validPositiveInt(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= max;
}

function validOptionalSpecifier(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && value.length > 0 && value.length <= STRING_LIMIT)
  );
}

function validateLocation(value: unknown): void {
  if (!isRecord(value)) return invalid();
  if (!validName(value['path'])) return invalid();
  if (!validPositiveInt(value['line'], MAX_LINE)) return invalid();
  if (value['column'] !== undefined && !validPositiveInt(value['column'], MAX_COLUMN))
    return invalid();
}

function validateOptionalFlag(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') return invalid();
  return value;
}

/**
 * Projects a single caller-extracted tree-sitter import inventory snapshot into
 * a deterministic `ImportModule` graph.
 */
export function projectTreeSitterImportGraph(
  input: TreeSitterImportInventoryInput,
): TreeSitterImportGraphResult {
  if (!isRecord(input)) return invalid();

  const revision = input['revision'];
  const rawModules = input['modules'];
  const rawImports = input['imports'];
  const extractionComplete = input['extractionComplete'];

  if (!validRevision(revision)) return invalid();
  if (typeof extractionComplete !== 'boolean') return invalid();
  if (!isDenseArray(rawModules) || rawModules.length > MODULE_LIMIT) return invalid();
  if (!isDenseArray(rawImports) || rawImports.length > IMPORT_SITE_LIMIT) return invalid();

  const trusted = validateOptionalFlag(input['trusted']);
  const pinned = validateOptionalFlag(input['pinned']);

  const moduleEdges = new Map<string, Set<string>>();
  for (const entry of rawModules) {
    if (!validName(entry) || moduleEdges.has(entry)) return invalid();
    moduleEdges.set(entry, new Set<string>());
  }

  const reasons = new Set<TreeSitterImportIncompleteReason>();
  if (!extractionComplete) reasons.add('extraction_incomplete');

  let excludedExternalCount = 0;

  for (const site of rawImports) {
    if (!isRecord(site)) return invalid();

    const sourceModule = site['module'];
    const location = site['location'];
    const resolution = site['resolution'];

    if (!validName(sourceModule)) return invalid();
    validateLocation(location);
    if (!isRecord(resolution)) return invalid();

    const sourceKnown = moduleEdges.has(sourceModule);
    if (!sourceKnown) reasons.add('unknown_source_module');

    const kind = resolution['kind'];
    if (kind === 'internal') {
      const target = resolution['target'];
      if (!validName(target)) return invalid();
      if (!moduleEdges.has(target)) {
        reasons.add('missing_internal_target');
        continue;
      }
      if (sourceKnown) {
        moduleEdges.get(sourceModule)!.add(target);
      }
      continue;
    }

    if (kind === 'external') {
      if (!validOptionalSpecifier(resolution['specifier'])) return invalid();
      excludedExternalCount += 1;
      continue;
    }

    if (kind === 'unresolved_dynamic') {
      if (!validOptionalSpecifier(resolution['specifier'])) return invalid();
      reasons.add('unresolved_dynamic_import');
      continue;
    }

    if (kind === 'ambiguous') {
      const candidates = resolution['candidates'];
      if (candidates !== undefined) {
        if (!isDenseArray(candidates) || candidates.length > MODULE_LIMIT) return invalid();
        for (const candidate of candidates) {
          if (!validName(candidate)) return invalid();
        }
      }
      reasons.add('ambiguous_target');
      continue;
    }

    return invalid();
  }

  const modules: ImportModule[] = [...moduleEdges.entries()]
    .sort(([a], [b]) => compareNames(a, b))
    .map(([module, targets]) => ({
      module,
      imports: [...targets].sort(compareNames),
    }));

  let collapsedEdgeCount = 0;
  for (const record of modules) collapsedEdgeCount += record.imports.length;

  const incompleteReasons = INCOMPLETE_REASON_ORDER.filter((reason) => reasons.has(reason));

  return {
    adapterVersion: TREE_SITTER_IMPORT_INVENTORY_VERSION,
    revision,
    evidenceCeiling: 'static_tool',
    trustedPinned: trusted && pinned,
    complete: incompleteReasons.length === 0,
    incompleteReasons,
    moduleCount: modules.length,
    collapsedEdgeCount,
    excludedExternalCount,
    modules,
  };
}

/**
 * Compares before (`base`) and after (`head`) tree-sitter import inventories
 * through `compareImportCycles` only when both graphs are complete.
 */
export function compareTreeSitterImportCycles(input: {
  readonly base: TreeSitterImportInventoryInput;
  readonly head: TreeSitterImportInventoryInput;
}): TreeSitterImportCycleComparison {
  if (!isRecord(input)) return invalid();

  const base = projectTreeSitterImportGraph(input['base'] as TreeSitterImportInventoryInput);
  const head = projectTreeSitterImportGraph(input['head'] as TreeSitterImportInventoryInput);
  const trustedPinned = base.trustedPinned && head.trustedPinned;

  if (!base.complete || !head.complete) {
    return {
      adapterVersion: TREE_SITTER_IMPORT_INVENTORY_VERSION,
      evidenceCeiling: 'static_tool',
      trustedPinned,
      status: 'incomplete',
      baseRevision: base.revision,
      headRevision: head.revision,
      baseIncompleteReasons: base.incompleteReasons,
      headIncompleteReasons: head.incompleteReasons,
      cycles: null,
    };
  }

  const delta = compareImportCycles({
    base: base.modules,
    head: head.modules,
  });

  return {
    adapterVersion: TREE_SITTER_IMPORT_INVENTORY_VERSION,
    evidenceCeiling: delta.evidenceCeiling,
    trustedPinned,
    status: 'compared',
    baseRevision: base.revision,
    headRevision: head.revision,
    validatorVersion: delta.validatorVersion,
    cycles: delta.cycles,
  };
}
