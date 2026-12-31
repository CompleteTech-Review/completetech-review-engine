/** Offline PolicyAudit comparator for normalized REUSE declaration scope changes. */

import {
  ReuseCoverageError,
  type ReuseMetadataCategory,
  type ReuseProvenanceOrigin,
  type ReuseToolProvenance,
} from './reuse-file-coverage.js';

export const REUSE_DECLARATION_SCOPE_VERSION = '1.0.0' as const;

const MAX_FILES = 10_000;
const MAX_DECLARATIONS = 5_000;
const MAX_DECLARATION_MATCHES = 20_000;
const MAX_MOVES = 10_000;
const MAX_PATH_LENGTH = 1_024;
const MAX_ID_LENGTH = 256;
const MAX_PROVENANCE_LENGTH = 256;
const MAX_TOTAL_TEXT_UNITS = 1_000_000;
const MAX_DIAGNOSTICS = 200;

export interface ReuseDeclarationScopeDeclaration {
  readonly id: string;
  /** Finite safe integer; higher values take precedence over lower values. */
  readonly precedence: number;
  readonly suppliesLicense: boolean;
  readonly suppliesCopyright: boolean;
  /** True when `matchedPaths` is the complete pre-expanded match set. */
  readonly expansionComplete: boolean;
  readonly matchedPaths: readonly string[];
}

export interface ReuseDeclarationScopeFileMetadata {
  readonly path: string;
  readonly observed: boolean;
  readonly headerHasLicense: boolean;
  readonly headerHasCopyright: boolean;
}

export interface ReuseDeclarationScopeSnapshot {
  readonly complete: boolean;
  readonly files: readonly ReuseDeclarationScopeFileMetadata[];
  readonly declarations: readonly ReuseDeclarationScopeDeclaration[];
}

export interface ReuseMovedFile {
  readonly from: string;
  readonly to: string;
}

export interface ReuseDeclarationScopeInput {
  readonly before: ReuseDeclarationScopeSnapshot;
  readonly after: ReuseDeclarationScopeSnapshot;
  readonly movedFiles?: readonly ReuseMovedFile[];
  readonly provenance: ReuseToolProvenance;
}

export type ReuseCategoryResolutionKind = 'covered' | 'missing' | 'ambiguous' | 'incomplete';

export type ReuseCoverageProviderKind = 'header' | 'declaration';

export interface ReuseCategoryResolution {
  readonly kind: ReuseCategoryResolutionKind;
  readonly provider: ReuseCoverageProviderKind | null;
  readonly coveringDeclarationIds: readonly string[];
  readonly topDeclarationIds: readonly string[];
  readonly conflictingDeclarationIds: readonly string[];
}

export type ReuseCategoryChangeKind =
  | 'stable_covered'
  | 'covered_with_fallback'
  | 'newly_covered'
  | 'newly_uncovered'
  | 'ambiguous_precedence'
  | 'incomplete_expansion'
  | 'still_missing';

export interface ReuseCategoryComparison {
  readonly before: ReuseCategoryResolution;
  readonly after: ReuseCategoryResolution;
  readonly change: ReuseCategoryChangeKind;
  readonly lostDeclarationIds: readonly string[];
  readonly gainedDeclarationIds: readonly string[];
}

export type ReuseScopeFileStatus =
  | 'newly_uncovered'
  | 'ambiguous_precedence'
  | 'incomplete_expansion'
  | 'covered_with_fallback'
  | 'stable_covered'
  | 'newly_covered'
  | 'still_missing'
  | 'removed_from_after'
  | 'added_in_after';

export interface ReuseDeclarationScopeFileEntry {
  readonly path: string;
  readonly beforePath: string | null;
  readonly moved: boolean;
  readonly status: ReuseScopeFileStatus;
  readonly license: ReuseCategoryComparison;
  readonly copyright: ReuseCategoryComparison;
}

export type ReuseScopeDiagnosticCode =
  | 'newly-uncovered-license'
  | 'newly-uncovered-copyright'
  | 'declaration-lost-with-fallback'
  | 'ambiguous-precedence'
  | 'incomplete-expansion'
  | 'partial-scan'
  | 'moved-file-uncovered'
  | 'unobserved-in-partial-after';

export interface ReuseScopeDiagnostic {
  readonly code: ReuseScopeDiagnosticCode;
  readonly path: string;
  readonly category?: ReuseMetadataCategory;
  readonly beforePath?: string;
  readonly lostDeclarationIds?: readonly string[];
  readonly fallbackProvider?: ReuseCoverageProviderKind;
  readonly fallbackDeclarationIds?: readonly string[];
  readonly conflictingDeclarationIds?: readonly string[];
}

export interface ReuseDeclarationScopeSummary {
  readonly comparedFiles: number;
  readonly movedFiles: number;
  readonly addedFiles: number;
  readonly removedFiles: number;
  readonly stableCoveredFiles: number;
  readonly coveredWithFallbackFiles: number;
  readonly newlyCoveredFiles: number;
  readonly newlyUncoveredFiles: number;
  readonly ambiguousPrecedenceFiles: number;
  readonly incompleteExpansionFiles: number;
  readonly stillMissingFiles: number;
  readonly beforeComplete: boolean;
  readonly afterComplete: boolean;
}

export interface ReuseDeclarationScopeResult {
  readonly validatorVersion: typeof REUSE_DECLARATION_SCOPE_VERSION;
  readonly provenance: ReuseToolProvenance;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly complete: boolean;
  readonly summary: ReuseDeclarationScopeSummary;
  readonly files: readonly ReuseDeclarationScopeFileEntry[];
  readonly diagnostics: readonly ReuseScopeDiagnostic[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

const VALID_ORIGINS = new Set<string>(['executed', 'caller_claimed', 'model_inferred']);
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

function isNonEmptyText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim().length > 0 &&
    !hasControlChar(value)
  );
}

function isExactNormalizedPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_PATH_LENGTH) return false;
  if (value !== value.trim()) return false;
  if (hasControlChar(value)) return false;
  if (value.includes('\\')) return false;
  if (value.startsWith('/') || value.endsWith('/')) return false;
  if (WINDOWS_DRIVE_PREFIX.test(value)) return false;

  const segments = value.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return false;
    }
  }
  return true;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function readProvenance(value: unknown): ReuseToolProvenance {
  if (typeof value !== 'object' || value === null) {
    throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
  }
  const raw = value as Record<string, unknown>;
  const origin = raw.origin;
  const tool = raw.tool;
  const version = raw.version;
  if (
    typeof origin !== 'string' ||
    !VALID_ORIGINS.has(origin) ||
    !isNonEmptyText(tool, MAX_PROVENANCE_LENGTH) ||
    !isNonEmptyText(version, MAX_PROVENANCE_LENGTH)
  ) {
    throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
  }
  return {
    origin: origin as ReuseProvenanceOrigin,
    tool,
    version,
  };
}

function captureArrayLength(value: unknown, maxLength: number, label: string): number {
  if (!Array.isArray(value)) {
    throw new ReuseCoverageError('invalid-input', `Invalid ${label}`);
  }
  const count = (value as { length: unknown }).length;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new ReuseCoverageError('invalid-input', `Invalid ${label}`);
  }
  if (count > maxLength) {
    throw new ReuseCoverageError('resource-limit', `${label} exceeds limit`);
  }
  return count;
}

interface TextBudget {
  used: number;
}

function chargeText(budget: TextBudget, value: string): void {
  budget.used += value.length;
  if (budget.used > MAX_TOTAL_TEXT_UNITS) {
    throw new ReuseCoverageError('resource-limit', 'Total text units exceed limit');
  }
}

interface CapturedFile {
  readonly path: string;
  readonly observed: boolean;
  readonly headerHasLicense: boolean;
  readonly headerHasCopyright: boolean;
}

interface CapturedDeclaration {
  readonly id: string;
  readonly precedence: number;
  readonly suppliesLicense: boolean;
  readonly suppliesCopyright: boolean;
  readonly expansionComplete: boolean;
}

interface CapturedSnapshot {
  readonly complete: boolean;
  readonly filesByPath: Map<string, CapturedFile>;
  readonly declarationsById: Map<string, CapturedDeclaration>;
  readonly applicableByPath: Map<string, CapturedDeclaration[]>;
  readonly incompleteDeclarations: CapturedDeclaration[];
}

function readSnapshot(value: unknown, budget: TextBudget, label: string): CapturedSnapshot {
  if (typeof value !== 'object' || value === null) {
    throw new ReuseCoverageError('invalid-input', `Invalid ${label} snapshot`);
  }
  const raw = value as Record<string, unknown>;
  const complete = raw.complete;
  if (typeof complete !== 'boolean') {
    throw new ReuseCoverageError('invalid-input', `Invalid ${label} completeness flag`);
  }

  const rawFiles = raw.files;
  const rawDeclarations = raw.declarations;
  const fileCount = captureArrayLength(rawFiles, MAX_FILES, `${label} files`);
  const declCount = captureArrayLength(rawDeclarations, MAX_DECLARATIONS, `${label} declarations`);

  const filesByPath = new Map<string, CapturedFile>();
  for (let i = 0; i < fileCount; i++) {
    if (!Object.hasOwn(rawFiles as object, i)) {
      throw new ReuseCoverageError('invalid-input', `Invalid ${label} file entry`);
    }
    const entry = (rawFiles as unknown[])[i];
    if (typeof entry !== 'object' || entry === null) {
      throw new ReuseCoverageError('invalid-input', `Invalid ${label} file entry`);
    }
    const rawEntry = entry as Record<string, unknown>;
    const path = rawEntry.path;
    const observed = rawEntry.observed;
    const headerHasLicense = rawEntry.headerHasLicense;
    const headerHasCopyright = rawEntry.headerHasCopyright;

    if (!isExactNormalizedPath(path)) {
      throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    }
    if (
      typeof observed !== 'boolean' ||
      typeof headerHasLicense !== 'boolean' ||
      typeof headerHasCopyright !== 'boolean'
    ) {
      throw new ReuseCoverageError('invalid-input', `Invalid ${label} file metadata flags`);
    }
    chargeText(budget, path);
    if (filesByPath.has(path)) {
      throw new ReuseCoverageError('duplicate-path', `Duplicate ${label} file path`);
    }
    filesByPath.set(path, { path, observed, headerHasLicense, headerHasCopyright });
  }

  const declarationsById = new Map<string, CapturedDeclaration>();
  const applicableByPath = new Map<string, CapturedDeclaration[]>();
  const incompleteDeclarations: CapturedDeclaration[] = [];
  let totalMatches = 0;

  for (let i = 0; i < declCount; i++) {
    if (!Object.hasOwn(rawDeclarations as object, i)) {
      throw new ReuseCoverageError('invalid-input', `Invalid ${label} declaration entry`);
    }
    const entry = (rawDeclarations as unknown[])[i];
    if (typeof entry !== 'object' || entry === null) {
      throw new ReuseCoverageError('invalid-input', `Invalid ${label} declaration entry`);
    }
    const rawEntry = entry as Record<string, unknown>;
    const id = rawEntry.id;
    const precedence = rawEntry.precedence;
    const suppliesLicense = rawEntry.suppliesLicense;
    const suppliesCopyright = rawEntry.suppliesCopyright;
    const expansionComplete = rawEntry.expansionComplete;
    const rawMatchedPaths = rawEntry.matchedPaths;

    if (!isNonEmptyText(id, MAX_ID_LENGTH)) {
      throw new ReuseCoverageError('invalid-input', 'Invalid declaration identity');
    }
    if (typeof precedence !== 'number' || !Number.isSafeInteger(precedence)) {
      throw new ReuseCoverageError('invalid-input', 'Invalid declaration precedence');
    }
    if (
      typeof suppliesLicense !== 'boolean' ||
      typeof suppliesCopyright !== 'boolean' ||
      typeof expansionComplete !== 'boolean'
    ) {
      throw new ReuseCoverageError('invalid-input', 'Invalid declaration flags');
    }
    chargeText(budget, id);
    if (declarationsById.has(id)) {
      throw new ReuseCoverageError('invalid-input', 'Duplicate declaration identity');
    }

    const matchCount = captureArrayLength(
      rawMatchedPaths,
      MAX_DECLARATION_MATCHES,
      `${label} declaration matchedPaths`,
    );
    totalMatches += matchCount;
    if (totalMatches > MAX_DECLARATION_MATCHES) {
      throw new ReuseCoverageError('resource-limit', 'Total declaration matches exceed limit');
    }

    const decl: CapturedDeclaration = {
      id,
      precedence,
      suppliesLicense,
      suppliesCopyright,
      expansionComplete,
    };
    declarationsById.set(id, decl);
    if (!expansionComplete) {
      incompleteDeclarations.push(decl);
    }

    const seenMatches = new Set<string>();
    for (let j = 0; j < matchCount; j++) {
      if (!Object.hasOwn(rawMatchedPaths as object, j)) {
        throw new ReuseCoverageError('invalid-input', 'Invalid declaration match entry');
      }
      const matchedPath = (rawMatchedPaths as unknown[])[j];
      if (!isExactNormalizedPath(matchedPath)) {
        throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
      }
      chargeText(budget, matchedPath);
      if (seenMatches.has(matchedPath)) {
        throw new ReuseCoverageError('duplicate-path', 'Duplicate path in declaration matches');
      }
      seenMatches.add(matchedPath);

      let list = applicableByPath.get(matchedPath);
      if (!list) {
        list = [];
        applicableByPath.set(matchedPath, list);
      }
      list.push(decl);
    }
  }

  return {
    complete,
    filesByPath,
    declarationsById,
    applicableByPath,
    incompleteDeclarations,
  };
}

function readMovedFiles(
  value: unknown,
  beforeFiles: Map<string, CapturedFile>,
  afterFiles: Map<string, CapturedFile>,
  budget: TextBudget,
): { fromTo: Map<string, string>; toFrom: Map<string, string> } {
  const fromTo = new Map<string, string>();
  const toFrom = new Map<string, string>();
  if (value === undefined) {
    return { fromTo, toFrom };
  }

  const moveCount = captureArrayLength(value, MAX_MOVES, 'movedFiles');
  for (let i = 0; i < moveCount; i++) {
    if (!Object.hasOwn(value as object, i)) {
      throw new ReuseCoverageError('invalid-input', 'Invalid movedFiles entry');
    }
    const entry = (value as unknown[])[i];
    if (typeof entry !== 'object' || entry === null) {
      throw new ReuseCoverageError('invalid-input', 'Invalid movedFiles entry');
    }
    const rawEntry = entry as Record<string, unknown>;
    const from = rawEntry.from;
    const to = rawEntry.to;
    if (!isExactNormalizedPath(from) || !isExactNormalizedPath(to)) {
      throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    }
    chargeText(budget, from);
    chargeText(budget, to);
    if (from === to) {
      throw new ReuseCoverageError('invalid-input', 'Move source and destination must differ');
    }
    if (fromTo.has(from) || toFrom.has(to)) {
      throw new ReuseCoverageError('duplicate-path', 'Duplicate path in movedFiles');
    }
    if (!beforeFiles.has(from) || !afterFiles.has(to)) {
      throw new ReuseCoverageError('invalid-input', 'Move path missing from snapshot inventory');
    }
    fromTo.set(from, to);
    toFrom.set(to, from);
  }

  return { fromTo, toFrom };
}

function suppliesCategory(decl: CapturedDeclaration, category: ReuseMetadataCategory): boolean {
  return category === 'license' ? decl.suppliesLicense : decl.suppliesCopyright;
}

function emptyResolution(kind: ReuseCategoryResolutionKind): ReuseCategoryResolution {
  return {
    kind,
    provider: null,
    coveringDeclarationIds: [],
    topDeclarationIds: [],
    conflictingDeclarationIds: [],
  };
}

function resolveCategory(
  snapshot: CapturedSnapshot,
  file: CapturedFile,
  category: ReuseMetadataCategory,
): { resolution: ReuseCategoryResolution; incompleteDueToPartialScan: boolean } {
  const headerSupplies = category === 'license' ? file.headerHasLicense : file.headerHasCopyright;
  if (file.observed && headerSupplies) {
    return {
      resolution: {
        kind: 'covered',
        provider: 'header',
        coveringDeclarationIds: [],
        topDeclarationIds: [],
        conflictingDeclarationIds: [],
      },
      incompleteDueToPartialScan: false,
    };
  }

  const applicable = snapshot.applicableByPath.get(file.path) ?? [];
  if (applicable.length > 0) {
    let maxPrecedence = applicable[0]!.precedence;
    for (let i = 1; i < applicable.length; i++) {
      if (applicable[i]!.precedence > maxPrecedence) {
        maxPrecedence = applicable[i]!.precedence;
      }
    }

    const applicableIds = new Set(applicable.map((d) => d.id));
    const top = applicable
      .filter((d) => d.precedence === maxPrecedence)
      .sort((a, b) => compareText(a.id, b.id));
    const topIds = top.map((d) => d.id);

    let anyTrue = false;
    let anyFalse = false;
    for (const decl of top) {
      if (suppliesCategory(decl, category)) {
        anyTrue = true;
      } else {
        anyFalse = true;
      }
    }

    if (anyTrue && anyFalse) {
      return {
        resolution: {
          kind: 'ambiguous',
          provider: null,
          coveringDeclarationIds: [],
          topDeclarationIds: topIds,
          conflictingDeclarationIds: topIds,
        },
        incompleteDueToPartialScan: false,
      };
    }

    if (anyTrue) {
      const hasOverridingIncomplete = snapshot.incompleteDeclarations.some(
        (decl) =>
          !applicableIds.has(decl.id) &&
          decl.precedence >= maxPrecedence &&
          !suppliesCategory(decl, category),
      );
      if (hasOverridingIncomplete) {
        return {
          resolution: {
            kind: 'incomplete',
            provider: null,
            coveringDeclarationIds: [],
            topDeclarationIds: topIds,
            conflictingDeclarationIds: [],
          },
          incompleteDueToPartialScan: false,
        };
      }
      return {
        resolution: {
          kind: 'covered',
          provider: 'declaration',
          coveringDeclarationIds: topIds,
          topDeclarationIds: topIds,
          conflictingDeclarationIds: [],
        },
        incompleteDueToPartialScan: false,
      };
    }

    const hasSupplyingIncomplete = snapshot.incompleteDeclarations.some(
      (decl) =>
        !applicableIds.has(decl.id) &&
        decl.precedence >= maxPrecedence &&
        suppliesCategory(decl, category),
    );
    if (hasSupplyingIncomplete) {
      return {
        resolution: {
          kind: 'incomplete',
          provider: null,
          coveringDeclarationIds: [],
          topDeclarationIds: topIds,
          conflictingDeclarationIds: [],
        },
        incompleteDueToPartialScan: false,
      };
    }

    if (!file.observed || !snapshot.complete) {
      return {
        resolution: {
          kind: 'incomplete',
          provider: null,
          coveringDeclarationIds: [],
          topDeclarationIds: topIds,
          conflictingDeclarationIds: [],
        },
        incompleteDueToPartialScan: !file.observed || !snapshot.complete,
      };
    }

    return {
      resolution: {
        kind: 'missing',
        provider: null,
        coveringDeclarationIds: [],
        topDeclarationIds: topIds,
        conflictingDeclarationIds: [],
      },
      incompleteDueToPartialScan: false,
    };
  }

  if (!file.observed || !snapshot.complete) {
    return {
      resolution: emptyResolution('incomplete'),
      incompleteDueToPartialScan: true,
    };
  }

  const hasSupplyingIncomplete = snapshot.incompleteDeclarations.some((decl) =>
    suppliesCategory(decl, category),
  );
  if (hasSupplyingIncomplete) {
    return {
      resolution: emptyResolution('incomplete'),
      incompleteDueToPartialScan: false,
    };
  }

  return {
    resolution: emptyResolution('missing'),
    incompleteDueToPartialScan: false,
  };
}

function compareCategory(
  before: ReuseCategoryResolution,
  after: ReuseCategoryResolution,
): ReuseCategoryComparison {
  const beforeSet = new Set(before.coveringDeclarationIds);
  const afterSet = new Set(after.coveringDeclarationIds);
  const lostDeclarationIds = before.coveringDeclarationIds.filter((id) => !afterSet.has(id));
  const gainedDeclarationIds = after.coveringDeclarationIds.filter((id) => !beforeSet.has(id));

  let change: ReuseCategoryChangeKind;
  if (after.kind === 'ambiguous') {
    change = 'ambiguous_precedence';
  } else if (after.kind === 'incomplete') {
    change = 'incomplete_expansion';
  } else if (after.kind === 'covered') {
    if (before.kind === 'covered') {
      if (lostDeclarationIds.length > 0 || before.provider !== after.provider) {
        change = 'covered_with_fallback';
      } else {
        change = 'stable_covered';
      }
    } else {
      change = 'newly_covered';
    }
  } else {
    change = before.kind === 'covered' ? 'newly_uncovered' : 'still_missing';
  }

  return {
    before,
    after,
    change,
    lostDeclarationIds,
    gainedDeclarationIds,
  };
}

function rollupFileStatus(
  license: ReuseCategoryChangeKind,
  copyright: ReuseCategoryChangeKind,
): ReuseScopeFileStatus {
  const priority: readonly ReuseScopeFileStatus[] = [
    'newly_uncovered',
    'ambiguous_precedence',
    'incomplete_expansion',
    'covered_with_fallback',
    'still_missing',
    'newly_covered',
    'stable_covered',
  ];
  for (const status of priority) {
    if (license === status || copyright === status) {
      return status;
    }
  }
  return 'stable_covered';
}

function pushCategoryDiagnostics(
  diagnostics: ReuseScopeDiagnostic[],
  path: string,
  beforePath: string | null,
  moved: boolean,
  category: ReuseMetadataCategory,
  comparison: ReuseCategoryComparison,
  afterIncompleteDueToPartialScan: boolean,
): void {
  if (comparison.change === 'newly_uncovered') {
    if (moved && beforePath !== null) {
      diagnostics.push({
        code: 'moved-file-uncovered',
        path,
        beforePath,
        category,
        lostDeclarationIds: comparison.lostDeclarationIds,
      });
    } else {
      diagnostics.push({
        code: category === 'license' ? 'newly-uncovered-license' : 'newly-uncovered-copyright',
        path,
        category,
        lostDeclarationIds: comparison.lostDeclarationIds,
      });
    }
  } else if (comparison.change === 'covered_with_fallback') {
    const diag: ReuseScopeDiagnostic =
      comparison.after.provider === 'declaration'
        ? {
            code: 'declaration-lost-with-fallback',
            path,
            category,
            lostDeclarationIds: comparison.lostDeclarationIds,
            fallbackProvider: 'declaration',
            fallbackDeclarationIds: comparison.after.coveringDeclarationIds,
          }
        : {
            code: 'declaration-lost-with-fallback',
            path,
            category,
            lostDeclarationIds: comparison.lostDeclarationIds,
            fallbackProvider: 'header',
          };
    diagnostics.push(diag);
  } else if (comparison.change === 'ambiguous_precedence') {
    diagnostics.push({
      code: 'ambiguous-precedence',
      path,
      category,
      conflictingDeclarationIds: comparison.after.conflictingDeclarationIds,
    });
  } else if (comparison.change === 'incomplete_expansion') {
    diagnostics.push({
      code: afterIncompleteDueToPartialScan ? 'partial-scan' : 'incomplete-expansion',
      path,
      category,
    });
  }
}

/**
 * Compares trusted before/after inventories of normalized REUSE declaration
 * scopes and per-file license/copyright header metadata to detect newly
 * uncovered files without interpreting legal obligations or expanding globs.
 *
 * This internal pure offline function performs no I/O, executes no tools, and
 * emits no compliance or release verdicts.
 */
export function evaluateReuseDeclarationScopeChange(
  input: ReuseDeclarationScopeInput,
): ReuseDeclarationScopeResult {
  if (typeof input !== 'object' || input === null) {
    throw new ReuseCoverageError('invalid-input', 'Invalid input');
  }

  const provenance = readProvenance(input.provenance);
  const budget: TextBudget = { used: 0 };
  const before = readSnapshot(input.before, budget, 'before');
  const after = readSnapshot(input.after, budget, 'after');
  const { fromTo, toFrom } = readMovedFiles(
    input.movedFiles,
    before.filesByPath,
    after.filesByPath,
    budget,
  );

  const files: ReuseDeclarationScopeFileEntry[] = [];
  const diagnostics: ReuseScopeDiagnostic[] = [];

  let comparedFiles = 0;
  let movedFiles = 0;
  let addedFiles = 0;
  let removedFiles = 0;
  let stableCoveredFiles = 0;
  let coveredWithFallbackFiles = 0;
  let newlyCoveredFiles = 0;
  let newlyUncoveredFiles = 0;
  let ambiguousPrecedenceFiles = 0;
  let incompleteExpansionFiles = 0;
  let stillMissingFiles = 0;

  const sortedAfterPaths = [...after.filesByPath.keys()].sort(compareText);
  const matchedBeforePaths = new Set<string>();

  for (const afterPath of sortedAfterPaths) {
    const afterFile = after.filesByPath.get(afterPath)!;
    const movedFrom = toFrom.get(afterPath);
    const moved = movedFrom !== undefined;
    const beforePath =
      movedFrom !== undefined
        ? movedFrom
        : !fromTo.has(afterPath) && before.filesByPath.has(afterPath)
          ? afterPath
          : null;
    const beforeFile =
      beforePath !== null && !moved
        ? before.filesByPath.get(afterPath)
        : movedFrom !== undefined
          ? before.filesByPath.get(movedFrom)
          : undefined;

    const afterLic = resolveCategory(after, afterFile, 'license');
    const afterCopy = resolveCategory(after, afterFile, 'copyright');

    if (!beforeFile) {
      addedFiles++;
      const license = compareCategory(emptyResolution('missing'), afterLic.resolution);
      const copyright = compareCategory(emptyResolution('missing'), afterCopy.resolution);
      files.push({
        path: afterPath,
        beforePath: null,
        moved: false,
        status: 'added_in_after',
        license,
        copyright,
      });
      if (afterLic.resolution.kind === 'ambiguous') {
        diagnostics.push({
          code: 'ambiguous-precedence',
          path: afterPath,
          category: 'license',
          conflictingDeclarationIds: afterLic.resolution.conflictingDeclarationIds,
        });
      } else if (afterLic.resolution.kind === 'incomplete') {
        diagnostics.push({
          code: afterLic.incompleteDueToPartialScan ? 'partial-scan' : 'incomplete-expansion',
          path: afterPath,
          category: 'license',
        });
      }
      if (afterCopy.resolution.kind === 'ambiguous') {
        diagnostics.push({
          code: 'ambiguous-precedence',
          path: afterPath,
          category: 'copyright',
          conflictingDeclarationIds: afterCopy.resolution.conflictingDeclarationIds,
        });
      } else if (afterCopy.resolution.kind === 'incomplete') {
        diagnostics.push({
          code: afterCopy.incompleteDueToPartialScan ? 'partial-scan' : 'incomplete-expansion',
          path: afterPath,
          category: 'copyright',
        });
      }
      continue;
    }

    matchedBeforePaths.add(beforeFile.path);
    comparedFiles++;
    if (moved) {
      movedFiles++;
    }

    const beforeLic = resolveCategory(before, beforeFile, 'license');
    const beforeCopy = resolveCategory(before, beforeFile, 'copyright');
    const license = compareCategory(beforeLic.resolution, afterLic.resolution);
    const copyright = compareCategory(beforeCopy.resolution, afterCopy.resolution);
    const status = rollupFileStatus(license.change, copyright.change);

    switch (status) {
      case 'stable_covered':
        stableCoveredFiles++;
        break;
      case 'covered_with_fallback':
        coveredWithFallbackFiles++;
        break;
      case 'newly_covered':
        newlyCoveredFiles++;
        break;
      case 'newly_uncovered':
        newlyUncoveredFiles++;
        break;
      case 'ambiguous_precedence':
        ambiguousPrecedenceFiles++;
        break;
      case 'incomplete_expansion':
        incompleteExpansionFiles++;
        break;
      case 'still_missing':
        stillMissingFiles++;
        break;
      default:
        break;
    }

    files.push({
      path: afterPath,
      beforePath: beforeFile.path,
      moved,
      status,
      license,
      copyright,
    });

    pushCategoryDiagnostics(
      diagnostics,
      afterPath,
      beforeFile.path,
      moved,
      'license',
      license,
      afterLic.incompleteDueToPartialScan,
    );
    pushCategoryDiagnostics(
      diagnostics,
      afterPath,
      beforeFile.path,
      moved,
      'copyright',
      copyright,
      afterCopy.incompleteDueToPartialScan,
    );
  }

  const sortedBeforePaths = [...before.filesByPath.keys()].sort(compareText);
  for (const beforePath of sortedBeforePaths) {
    if (matchedBeforePaths.has(beforePath) || fromTo.has(beforePath)) {
      continue;
    }
    const beforeFile = before.filesByPath.get(beforePath)!;
    removedFiles++;
    const beforeLic = resolveCategory(before, beforeFile, 'license');
    const beforeCopy = resolveCategory(before, beforeFile, 'copyright');
    const afterFallback = emptyResolution(after.complete ? 'missing' : 'incomplete');
    files.push({
      path: beforePath,
      beforePath,
      moved: false,
      status: 'removed_from_after',
      license: compareCategory(beforeLic.resolution, afterFallback),
      copyright: compareCategory(beforeCopy.resolution, afterFallback),
    });
    if (!after.complete) {
      diagnostics.push({
        code: 'unobserved-in-partial-after',
        path: beforePath,
      });
    }
  }

  files.sort(
    (left, right) =>
      compareText(left.path, right.path) ||
      compareText(left.beforePath ?? '', right.beforePath ?? ''),
  );

  diagnostics.sort(
    (left, right) =>
      compareText(left.path, right.path) ||
      compareText(left.code, right.code) ||
      compareText(left.category ?? '', right.category ?? ''),
  );

  const totalDiagnostics = diagnostics.length;
  const boundedDiagnostics =
    totalDiagnostics > MAX_DIAGNOSTICS ? diagnostics.slice(0, MAX_DIAGNOSTICS) : diagnostics;

  const complete =
    before.complete &&
    after.complete &&
    before.incompleteDeclarations.length === 0 &&
    after.incompleteDeclarations.length === 0;

  return {
    validatorVersion: REUSE_DECLARATION_SCOPE_VERSION,
    provenance,
    evidenceLevel: provenance.origin === 'executed' ? 'static_tool' : 'model_inferred',
    complete,
    summary: {
      comparedFiles,
      movedFiles,
      addedFiles,
      removedFiles,
      stableCoveredFiles,
      coveredWithFallbackFiles,
      newlyCoveredFiles,
      newlyUncoveredFiles,
      ambiguousPrecedenceFiles,
      incompleteExpansionFiles,
      stillMissingFiles,
      beforeComplete: before.complete,
      afterComplete: after.complete,
    },
    files,
    diagnostics: boundedDiagnostics,
    totalDiagnostics,
    diagnosticsTruncated: totalDiagnostics > MAX_DIAGNOSTICS,
  };
}
