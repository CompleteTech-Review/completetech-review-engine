/** Offline ReleaseGuard check comparing ordered package export array alternatives. */
export const RELEASE_EXPORT_ARRAY_FALLBACK_LOSS_VERSION = '1.0.0';

const MAX_ENTRIES = 1000;
const MAX_ALTERNATIVES_PER_ENTRY = 64;
const MAX_PACKED_FILES = 10000;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_SUBPATH_LENGTH = 512;
const MAX_CONDITION_LENGTH = 64;
const MAX_PATH_LENGTH = 512;

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_RE =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const CONDITION_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const PRINTABLE_ASCII_RE = /^[\x20-\x7e]+$/;

export type ExportAlternativeOutcome = 'acceptable' | 'invalid-target' | 'unsupported';

export type ExportResolutionEvidence = 'resolved-acceptable' | 'resolved-skipped' | 'unresolved';

export interface ExportArrayAlternative {
  readonly targetPath: string | null;
  readonly outcome: ExportAlternativeOutcome;
  /** Explicit normalized resolution evidence required when outcome is `unsupported`. */
  readonly resolutionEvidence?: ExportResolutionEvidence;
}

export interface ExportArrayEntry {
  readonly subpath: string;
  readonly condition: string;
  readonly alternatives: readonly ExportArrayAlternative[];
}

export interface PackageExportArraySnapshot {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly entries: readonly ExportArrayEntry[];
  readonly packedFiles: readonly string[];
  readonly unresolvedEntries?: boolean;
}

export interface CompareReleaseExportArrayFallbackLossInput {
  readonly base: PackageExportArraySnapshot;
  readonly head: PackageExportArraySnapshot;
}

export type ReleaseExportArrayFallbackLossDiagnostic =
  | {
      readonly code: 'selected-target-changed';
      readonly packageName: string;
      readonly subpath: string;
      readonly condition: string;
      readonly beforeTargetPath: string;
      readonly beforeIndex: number;
      readonly afterTargetPath: string;
      readonly afterIndex: number;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'fallback-lost';
      readonly packageName: string;
      readonly subpath: string;
      readonly condition: string;
      readonly beforeTargetPath: string;
      readonly beforeIndex: number;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'invalid-target-fallback';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath: string;
      readonly condition: string;
      readonly skippedIndex: number;
      readonly selectedIndex: number;
      readonly selectedTargetPath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-target';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath: string;
      readonly condition: string;
      readonly targetPath: string;
      readonly index: number;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'missing-resolution-evidence';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath: string;
      readonly condition: string;
      readonly index: number;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-inventory';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-entries';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseExportArrayFallbackLossResult {
  readonly validatorVersion: typeof RELEASE_EXPORT_ARRAY_FALLBACK_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseExportArrayFallbackLossDiagnostic[];
}

interface NormalizedAlternative {
  readonly targetPath: string | null;
  readonly outcome: ExportAlternativeOutcome;
  readonly resolutionEvidence: ExportResolutionEvidence | undefined;
}

interface NormalizedEntry {
  readonly subpath: string;
  readonly condition: string;
  readonly alternatives: readonly NormalizedAlternative[];
}

interface NormalizedSnapshot {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly unresolvedEntries: boolean;
  readonly entries: Map<string, NormalizedEntry>;
  readonly packedFiles: Set<string>;
}

interface EvaluatedEntry {
  readonly subpath: string;
  readonly condition: string;
  readonly selection: { readonly targetPath: string; readonly index: number } | undefined;
  readonly unresolved: boolean;
  readonly missingFile: boolean;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const entryKey = (subpath: string, condition: string): string =>
  JSON.stringify([subpath, condition]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeRelativePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    return invalid();
  }
  const stripped = value.startsWith('./') ? value.slice(2) : value;
  if (stripped.length === 0 || stripped.startsWith('/') || stripped.endsWith('/')) {
    return invalid();
  }
  const segments = stripped.split('/');
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !PATH_SEGMENT_RE.test(segment)) {
      return invalid();
    }
  }
  return segments.join('/');
}

function normalizeOpaqueTarget(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    !PRINTABLE_ASCII_RE.test(value)
  ) {
    return invalid();
  }
  return value;
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (!isObject(value)) return invalid();
  const { packageName, inventoryComplete, entries, packedFiles, unresolvedEntries } = value;
  if (
    typeof packageName !== 'string' ||
    packageName.length > MAX_PACKAGE_NAME_LENGTH ||
    !PACKAGE_NAME_RE.test(packageName) ||
    typeof inventoryComplete !== 'boolean' ||
    (unresolvedEntries !== undefined && typeof unresolvedEntries !== 'boolean') ||
    !Array.isArray(entries) ||
    entries.length > MAX_ENTRIES ||
    !Array.isArray(packedFiles) ||
    packedFiles.length > MAX_PACKED_FILES
  ) {
    return invalid();
  }

  const normalizedFiles = new Set<string>();
  for (let i = 0; i < packedFiles.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(packedFiles, i)) return invalid();
    const file = normalizeRelativePath(packedFiles[i]);
    if (normalizedFiles.has(file)) return invalid();
    normalizedFiles.add(file);
  }

  const normalizedEntries = new Map<string, NormalizedEntry>();
  for (let i = 0; i < entries.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(entries, i)) return invalid();
    const raw = entries[i];
    if (!isObject(raw)) return invalid();
    const { subpath, condition, alternatives } = raw;
    if (
      typeof subpath !== 'string' ||
      subpath.length > MAX_SUBPATH_LENGTH ||
      !SUBPATH_RE.test(subpath) ||
      typeof condition !== 'string' ||
      condition.length > MAX_CONDITION_LENGTH ||
      !CONDITION_RE.test(condition) ||
      !Array.isArray(alternatives) ||
      alternatives.length > MAX_ALTERNATIVES_PER_ENTRY
    ) {
      return invalid();
    }

    const key = entryKey(subpath, condition);
    if (normalizedEntries.has(key)) return invalid();

    const normalizedAlternatives: NormalizedAlternative[] = [];
    for (let j = 0; j < alternatives.length; j += 1) {
      if (!Object.prototype.hasOwnProperty.call(alternatives, j)) return invalid();
      const alt = alternatives[j];
      if (!isObject(alt)) return invalid();
      const { targetPath, outcome, resolutionEvidence } = alt;
      if (outcome !== 'acceptable' && outcome !== 'invalid-target' && outcome !== 'unsupported') {
        return invalid();
      }
      if (outcome !== 'unsupported' && resolutionEvidence !== undefined) {
        return invalid();
      }
      if (
        resolutionEvidence !== undefined &&
        resolutionEvidence !== 'resolved-acceptable' &&
        resolutionEvidence !== 'resolved-skipped' &&
        resolutionEvidence !== 'unresolved'
      ) {
        return invalid();
      }

      const requiresRelativePath =
        outcome === 'acceptable' || resolutionEvidence === 'resolved-acceptable';
      const normalizedTarget = requiresRelativePath
        ? normalizeRelativePath(targetPath)
        : normalizeOpaqueTarget(targetPath);

      normalizedAlternatives.push({
        targetPath: normalizedTarget,
        outcome,
        resolutionEvidence,
      });
    }

    normalizedEntries.set(key, {
      subpath,
      condition,
      alternatives: normalizedAlternatives,
    });
  }

  return {
    packageName,
    inventoryComplete,
    unresolvedEntries: unresolvedEntries === true,
    entries: normalizedEntries,
    packedFiles: normalizedFiles,
  };
}

function diagnosticIndex(diagnostic: ReleaseExportArrayFallbackLossDiagnostic): number {
  if ('skippedIndex' in diagnostic) return diagnostic.skippedIndex;
  if ('index' in diagnostic) return diagnostic.index;
  if ('beforeIndex' in diagnostic) return diagnostic.beforeIndex;
  return -1;
}

function diagnosticOrder(
  a: ReleaseExportArrayFallbackLossDiagnostic,
  b: ReleaseExportArrayFallbackLossDiagnostic,
): number {
  const byCode = compare(a.code, b.code);
  if (byCode !== 0) return byCode;
  const aSubpath = 'subpath' in a ? a.subpath : '';
  const bSubpath = 'subpath' in b ? b.subpath : '';
  const bySubpath = compare(aSubpath, bSubpath);
  if (bySubpath !== 0) return bySubpath;
  const aCondition = 'condition' in a ? a.condition : '';
  const bCondition = 'condition' in b ? b.condition : '';
  const byCondition = compare(aCondition, bCondition);
  if (byCondition !== 0) return byCondition;
  const aSide = 'side' in a ? a.side : '';
  const bSide = 'side' in b ? b.side : '';
  const bySide = compare(aSide, bSide);
  if (bySide !== 0) return bySide;
  return diagnosticIndex(a) - diagnosticIndex(b);
}

/**
 * Compare ordered package export alternatives for base and head snapshots using
 * release-entrypoint-targets `(packageName, subpath, condition)` identities.
 * Does not install packages, read files, resolve patterns, or execute modules.
 */
export function compareReleaseExportArrayFallbackLoss(
  input: CompareReleaseExportArrayFallbackLossInput,
): ReleaseExportArrayFallbackLossResult {
  if (!isObject(input)) return invalid();
  const base = normalizeSnapshot(input.base);
  const head = normalizeSnapshot(input.head);
  if (base.packageName !== head.packageName) return invalid();

  const packageName = head.packageName;
  const diagnostics: ReleaseExportArrayFallbackLossDiagnostic[] = [];
  let inconclusive = false;

  for (const [side, snapshot] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!snapshot.inventoryComplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-inventory',
        packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    if (snapshot.unresolvedEntries) {
      inconclusive = true;
      diagnostics.push({
        code: 'unresolved-entries',
        packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }

  const ready =
    base.inventoryComplete &&
    head.inventoryComplete &&
    !base.unresolvedEntries &&
    !head.unresolvedEntries;

  if (ready) {
    const evaluateSnapshot = (
      side: 'base' | 'head',
      snapshot: NormalizedSnapshot,
    ): Map<string, EvaluatedEntry> => {
      const evaluated = new Map<string, EvaluatedEntry>();
      for (const [key, entry] of snapshot.entries.entries()) {
        const skippedInvalidIndices: number[] = [];
        let selection: { readonly targetPath: string; readonly index: number } | undefined;
        let unresolved = false;
        let missingFile = false;

        for (let i = 0; i < entry.alternatives.length; i += 1) {
          const alt = entry.alternatives[i];
          if (alt === undefined) return invalid();
          if (alt.outcome === 'invalid-target') {
            skippedInvalidIndices.push(i);
            continue;
          }
          if (alt.outcome === 'unsupported') {
            if (alt.resolutionEvidence === 'resolved-skipped') {
              continue;
            }
            if (alt.resolutionEvidence === undefined || alt.resolutionEvidence === 'unresolved') {
              unresolved = true;
              inconclusive = true;
              diagnostics.push({
                code: 'missing-resolution-evidence',
                packageName,
                side,
                subpath: entry.subpath,
                condition: entry.condition,
                index: i,
                evidenceLevel: 'static_tool',
              });
              break;
            }
          }

          if (alt.targetPath === null) return invalid();
          selection = { targetPath: alt.targetPath, index: i };
          for (const skippedIndex of skippedInvalidIndices) {
            diagnostics.push({
              code: 'invalid-target-fallback',
              packageName,
              side,
              subpath: entry.subpath,
              condition: entry.condition,
              skippedIndex,
              selectedIndex: i,
              selectedTargetPath: alt.targetPath,
              evidenceLevel: 'static_tool',
            });
          }
          if (!snapshot.packedFiles.has(alt.targetPath)) {
            missingFile = true;
            inconclusive = true;
            diagnostics.push({
              code: 'missing-target',
              packageName,
              side,
              subpath: entry.subpath,
              condition: entry.condition,
              targetPath: alt.targetPath,
              index: i,
              evidenceLevel: 'static_tool',
            });
          }
          break;
        }

        evaluated.set(key, {
          subpath: entry.subpath,
          condition: entry.condition,
          selection,
          unresolved,
          missingFile,
        });
      }
      return evaluated;
    };

    const baseEvaluated = evaluateSnapshot('base', base);
    const headEvaluated = evaluateSnapshot('head', head);

    const headSubpaths = new Set<string>();
    for (const entry of head.entries.values()) {
      headSubpaths.add(entry.subpath);
    }

    for (const [key, baseEntry] of baseEvaluated.entries()) {
      if (!headSubpaths.has(baseEntry.subpath)) continue;
      if (baseEntry.unresolved || baseEntry.selection === undefined) continue;

      const headEntry = headEvaluated.get(key);
      if (headEntry?.unresolved) continue;

      if (headEntry === undefined || headEntry.selection === undefined) {
        diagnostics.push({
          code: 'fallback-lost',
          packageName,
          subpath: baseEntry.subpath,
          condition: baseEntry.condition,
          beforeTargetPath: baseEntry.selection.targetPath,
          beforeIndex: baseEntry.selection.index,
          evidenceLevel: 'static_tool',
        });
        continue;
      }

      if (
        !baseEntry.missingFile &&
        !headEntry.missingFile &&
        baseEntry.selection.targetPath !== headEntry.selection.targetPath
      ) {
        diagnostics.push({
          code: 'selected-target-changed',
          packageName,
          subpath: baseEntry.subpath,
          condition: baseEntry.condition,
          beforeTargetPath: baseEntry.selection.targetPath,
          beforeIndex: baseEntry.selection.index,
          afterTargetPath: headEntry.selection.targetPath,
          afterIndex: headEntry.selection.index,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort(diagnosticOrder);

  return {
    validatorVersion: RELEASE_EXPORT_ARRAY_FALLBACK_LOSS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
