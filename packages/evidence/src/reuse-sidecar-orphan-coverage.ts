/** Offline comparison of normalized REUSE sidecar associations across file renames. */

import { ReuseCoverageError, type ReuseToolProvenance } from './reuse-file-coverage.js';

export const REUSE_SIDECAR_ORPHAN_COVERAGE_VERSION = '1.0.0' as const;

const MAX_FILES = 10_000;
const MAX_SIDECARS = 10_000;
const MAX_MOVES = 10_000;
const MAX_PATH_LENGTH = 1_024;
const MAX_TEXT_UNITS = 1_000_000;
const MAX_DIAGNOSTICS = 200;
const VALID_ORIGINS = new Set(['executed', 'caller_claimed', 'model_inferred']);
const DRIVE_PREFIX = /^[A-Za-z]:/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export interface ReuseSidecarFile {
  readonly path: string;
  readonly observed: boolean;
  /** Effective metadata includes embedded headers and applicable directory declarations. */
  readonly hasLicense: boolean;
  readonly hasCopyright: boolean;
}

export interface ReuseLicenseSidecar {
  readonly path: string;
  readonly targetPath: string;
}

export interface ReuseSidecarSnapshot {
  readonly complete: boolean;
  readonly files: readonly ReuseSidecarFile[];
  readonly sidecars: readonly ReuseLicenseSidecar[];
}

export interface ReuseSidecarMovedFile {
  readonly from: string;
  readonly to: string;
}

export interface ReuseSidecarOrphanCoverageInput {
  readonly before: ReuseSidecarSnapshot;
  readonly after: ReuseSidecarSnapshot;
  readonly movedFiles: readonly ReuseSidecarMovedFile[];
  readonly provenance: ReuseToolProvenance;
}

export interface ReuseSidecarOrphanFileResult {
  readonly path: string;
  readonly beforePath: string | null;
  readonly moved: boolean;
  readonly newlyUncovered: readonly ('license' | 'copyright')[];
}

export type ReuseSidecarOrphanDiagnostic =
  | {
      readonly code: 'newly-uncovered-license' | 'newly-uncovered-copyright';
      readonly path: string;
      readonly beforePath: string;
    }
  | {
      readonly code: 'orphaned-license-sidecar';
      readonly path: string;
      readonly targetPath: string;
      readonly destinationPath: string;
    };

export interface ReuseSidecarOrphanCoverageResult {
  readonly validatorVersion: typeof REUSE_SIDECAR_ORPHAN_COVERAGE_VERSION;
  readonly provenance: ReuseToolProvenance;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly complete: boolean;
  readonly files: readonly ReuseSidecarOrphanFileResult[];
  readonly diagnostics: readonly ReuseSidecarOrphanDiagnostic[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

function path(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH)
    return false;
  if (
    value !== value.trim() ||
    value.includes('\\') ||
    value.startsWith('/') ||
    value.endsWith('/')
  )
    return false;
  if (DRIVE_PREFIX.test(value) || hasControlChar(value)) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

function array(value: unknown, max: number, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new ReuseCoverageError('invalid-input', `Invalid ${label}`);
  if (value.length > max) throw new ReuseCoverageError('resource-limit', `${label} exceeds limit`);
  return value;
}

function readProvenance(value: unknown): ReuseToolProvenance {
  if (typeof value !== 'object' || value === null)
    throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
  const item = value as Record<string, unknown>;
  if (
    !VALID_ORIGINS.has(String(item.origin)) ||
    typeof item.tool !== 'string' ||
    typeof item.version !== 'string' ||
    !item.tool.trim() ||
    !item.version.trim() ||
    item.tool.length > 256 ||
    item.version.length > 256 ||
    hasControlChar(item.tool) ||
    hasControlChar(item.version)
  ) {
    throw new ReuseCoverageError('invalid-provenance', 'Invalid tool provenance');
  }
  return {
    origin: item.origin as ReuseToolProvenance['origin'],
    tool: item.tool,
    version: item.version,
  };
}

interface CapturedSnapshot {
  readonly complete: boolean;
  readonly files: Map<string, ReuseSidecarFile>;
  readonly sidecars: Map<string, string>;
}

function readSnapshot(value: unknown, budget: { used: number }): CapturedSnapshot {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof (value as ReuseSidecarSnapshot).complete !== 'boolean'
  ) {
    throw new ReuseCoverageError('invalid-input', 'Invalid snapshot');
  }
  const raw = value as ReuseSidecarSnapshot;
  const files = new Map<string, ReuseSidecarFile>();
  for (const entry of array(raw.files, MAX_FILES, 'files')) {
    if (typeof entry !== 'object' || entry === null)
      throw new ReuseCoverageError('invalid-input', 'Invalid file');
    const file = entry as ReuseSidecarFile;
    if (!path(file.path)) throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    if (
      typeof file.observed !== 'boolean' ||
      typeof file.hasLicense !== 'boolean' ||
      typeof file.hasCopyright !== 'boolean'
    ) {
      throw new ReuseCoverageError('invalid-input', 'Invalid file metadata');
    }
    budget.used += file.path.length;
    if (budget.used > MAX_TEXT_UNITS)
      throw new ReuseCoverageError('resource-limit', 'Total text units exceed limit');
    if (files.has(file.path)) throw new ReuseCoverageError('duplicate-path', 'Duplicate file path');
    files.set(file.path, {
      path: file.path,
      observed: file.observed,
      hasLicense: file.hasLicense,
      hasCopyright: file.hasCopyright,
    });
  }
  const sidecars = new Map<string, string>();
  for (const entry of array(raw.sidecars, MAX_SIDECARS, 'sidecars')) {
    if (typeof entry !== 'object' || entry === null)
      throw new ReuseCoverageError('invalid-input', 'Invalid sidecar');
    const sidecar = entry as ReuseLicenseSidecar;
    if (!path(sidecar.path) || !path(sidecar.targetPath))
      throw new ReuseCoverageError('invalid-path', 'Invalid normalized path');
    if (sidecar.path !== `${sidecar.targetPath}.license`)
      throw new ReuseCoverageError('invalid-input', 'Invalid sidecar association');
    budget.used += sidecar.path.length + sidecar.targetPath.length;
    if (budget.used > MAX_TEXT_UNITS)
      throw new ReuseCoverageError('resource-limit', 'Total text units exceed limit');
    if (sidecars.has(sidecar.path))
      throw new ReuseCoverageError('duplicate-path', 'Duplicate sidecar path');
    sidecars.set(sidecar.path, sidecar.targetPath);
  }
  return { complete: raw.complete, files, sidecars };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares explicit inventories and caller-normalized effective metadata; performs no checkout scan or legal interpretation. */
export function evaluateReuseSidecarOrphanCoverage(
  input: ReuseSidecarOrphanCoverageInput,
): ReuseSidecarOrphanCoverageResult {
  if (typeof input !== 'object' || input === null)
    throw new ReuseCoverageError('invalid-input', 'Invalid input');
  const provenance = readProvenance(input.provenance);
  const budget = { used: 0 };
  const before = readSnapshot(input.before, budget);
  const after = readSnapshot(input.after, budget);
  const moves = array(input.movedFiles, MAX_MOVES, 'moved files') as ReuseSidecarMovedFile[];
  const fromTo = new Map<string, string>();
  const toFrom = new Map<string, string>();
  for (const move of moves) {
    if (
      !move ||
      !path(move.from) ||
      !path(move.to) ||
      move.from === move.to ||
      !before.files.has(move.from) ||
      !after.files.has(move.to)
    ) {
      throw new ReuseCoverageError('invalid-input', 'Invalid moved file');
    }
    if (fromTo.has(move.from) || toFrom.has(move.to))
      throw new ReuseCoverageError('invalid-input', 'Ambiguous moved file association');
    fromTo.set(move.from, move.to);
    toFrom.set(move.to, move.from);
  }

  const files: ReuseSidecarOrphanFileResult[] = [];
  const diagnostics: ReuseSidecarOrphanDiagnostic[] = [];
  for (const afterFile of [...after.files.values()].sort((a, b) => compareText(a.path, b.path))) {
    const beforePath =
      toFrom.get(afterFile.path) ??
      (!fromTo.has(afterFile.path) && before.files.has(afterFile.path) ? afterFile.path : null);
    const beforeFile = beforePath === null ? undefined : before.files.get(beforePath);
    const missing: ('license' | 'copyright')[] = [];
    if (
      beforeFile &&
      beforeFile.observed &&
      beforeFile.hasLicense &&
      afterFile.observed &&
      !afterFile.hasLicense
    )
      missing.push('license');
    if (
      beforeFile &&
      beforeFile.observed &&
      beforeFile.hasCopyright &&
      afterFile.observed &&
      !afterFile.hasCopyright
    )
      missing.push('copyright');
    files.push({
      path: afterFile.path,
      beforePath,
      moved: beforePath !== null && beforePath !== afterFile.path,
      newlyUncovered: missing,
    });
    if (beforePath !== null && before.complete && after.complete) {
      for (const category of missing)
        diagnostics.push({
          code: category === 'license' ? 'newly-uncovered-license' : 'newly-uncovered-copyright',
          path: afterFile.path,
          beforePath,
        });
      if (
        missing.includes('license') &&
        toFrom.has(afterFile.path) &&
        !after.files.has(beforePath)
      ) {
        const oldSidecar = `${beforePath}.license`;
        if (after.sidecars.get(oldSidecar) === beforePath) {
          diagnostics.push({
            code: 'orphaned-license-sidecar',
            path: oldSidecar,
            targetPath: beforePath,
            destinationPath: afterFile.path,
          });
        }
      }
    }
  }
  diagnostics.sort((a, b) => compareText(a.path, b.path) || compareText(a.code, b.code));
  return {
    validatorVersion: REUSE_SIDECAR_ORPHAN_COVERAGE_VERSION,
    provenance,
    evidenceLevel: provenance.origin === 'executed' ? 'static_tool' : 'model_inferred',
    complete: before.complete && after.complete,
    files,
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    totalDiagnostics: diagnostics.length,
    diagnosticsTruncated: diagnostics.length > MAX_DIAGNOSTICS,
  };
}
