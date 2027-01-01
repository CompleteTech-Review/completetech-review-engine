/** Offline comparison of caller-normalized REUSE copyright holder inventories. */

import {
  ReuseCoverageError,
  type ReuseProvenanceOrigin,
  type ReuseToolProvenance,
} from './reuse-file-coverage.js';

export const REUSE_COPYRIGHT_HOLDER_LOSS_VERSION = '1.0.0' as const;
const MAX_FILES = 10_000;
const MAX_DECLARATIONS = 50_000;
const MAX_PATH_LENGTH = 1_024;
const MAX_ID_LENGTH = 256;
const MAX_PROVENANCE_LENGTH = 256;
const MAX_TOTAL_TEXT_UNITS = 1_000_000;
const MAX_DIAGNOSTICS = 200;

export interface ReuseCopyrightSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}
export interface ReuseCopyrightDeclaration {
  /** Opaque caller-assigned identity. Never provide a holder name here. */
  readonly holderId: string;
  /** Caller-normalized copyright year range, retained as metadata only. */
  readonly yearRange: string;
  readonly source: ReuseCopyrightSourceLocation;
}
export interface ReuseCopyrightFileObservation {
  readonly path: string;
  readonly declarations: readonly ReuseCopyrightDeclaration[];
}
export interface ReuseCopyrightSnapshot {
  readonly schemaVersion: 1;
  readonly complete: boolean;
  readonly files: readonly ReuseCopyrightFileObservation[];
}
export interface ReuseCopyrightHolderLossInput {
  readonly before: ReuseCopyrightSnapshot;
  readonly after: ReuseCopyrightSnapshot;
  readonly provenance: ReuseToolProvenance;
}
export type ReuseCopyrightChange = 'holder_lost_partial' | 'notice_removed' | 'year_range_changed';
export interface ReuseCopyrightHolderLossDiagnostic {
  readonly code: ReuseCopyrightChange;
  readonly path: string;
  readonly holderId?: string;
  readonly beforeSources?: readonly ReuseCopyrightSourceLocation[];
  readonly afterSources?: readonly ReuseCopyrightSourceLocation[];
  readonly beforeYearRanges?: readonly string[];
  readonly afterYearRanges?: readonly string[];
}
export interface ReuseCopyrightHolderLossResult {
  readonly validatorVersion: typeof REUSE_COPYRIGHT_HOLDER_LOSS_VERSION;
  readonly provenance: ReuseToolProvenance;
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly complete: boolean;
  readonly summary: {
    readonly comparedFiles: number;
    readonly partialHolderLosses: number;
    readonly removedNotices: number;
    readonly changedYearRanges: number;
    readonly unknownFiles: number;
  };
  readonly diagnostics: readonly ReuseCopyrightHolderLossDiagnostic[];
  readonly totalDiagnostics: number;
  readonly diagnosticsTruncated: boolean;
}

function fail(code: ConstructorParameters<typeof ReuseCoverageError>[0], message: string): never {
  throw new ReuseCoverageError(code, message);
}
function validText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim() === value &&
    !hasControlCharacters(value)
  );
}
function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function validPath(value: unknown): value is string {
  return (
    validText(value, MAX_PATH_LENGTH) &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !value.includes('\\') &&
    !/^[A-Za-z]:/u.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function readProvenance(value: unknown): ReuseToolProvenance {
  if (typeof value !== 'object' || value === null)
    return fail('invalid-provenance', 'Invalid tool provenance');
  const raw = value as Record<string, unknown>;
  if (
    !['executed', 'caller_claimed', 'model_inferred'].includes(String(raw.origin)) ||
    !validText(raw.tool, MAX_PROVENANCE_LENGTH) ||
    !validText(raw.version, MAX_PROVENANCE_LENGTH)
  )
    return fail('invalid-provenance', 'Invalid tool provenance');
  return { origin: raw.origin as ReuseProvenanceOrigin, tool: raw.tool, version: raw.version };
}
interface CapturedFile {
  path: string;
  holders: Map<string, { years: Set<string>; sources: ReuseCopyrightSourceLocation[] }>;
}
function captureSnapshot(value: unknown): { complete: boolean; files: Map<string, CapturedFile> } {
  if (typeof value !== 'object' || value === null) return fail('invalid-input', 'Invalid snapshot');
  const raw = value as Record<string, unknown>;
  if (raw.schemaVersion !== 1 || typeof raw.complete !== 'boolean' || !Array.isArray(raw.files))
    return fail('invalid-input', 'Invalid snapshot');
  if (raw.files.length > MAX_FILES) return fail('resource-limit', 'Snapshot exceeds file limit');
  let declarations = 0;
  let textUnits = 0;
  const files = new Map<string, CapturedFile>();
  for (let i = 0; i < raw.files.length; i++) {
    if (!Object.hasOwn(raw.files, i)) return fail('invalid-input', 'Invalid file entry');
    const item = raw.files[i] as Record<string, unknown>;
    if (
      !item ||
      typeof item !== 'object' ||
      !validPath(item.path) ||
      !Array.isArray(item.declarations)
    )
      return fail('invalid-observation', 'Invalid file observation');
    if (files.has(item.path)) return fail('duplicate-path', 'Duplicate file path');
    const captured: CapturedFile = { path: item.path, holders: new Map() };
    for (let j = 0; j < item.declarations.length; j++) {
      if (!Object.hasOwn(item.declarations, j))
        return fail('invalid-observation', 'Invalid declaration');
      if (++declarations > MAX_DECLARATIONS)
        return fail('resource-limit', 'Snapshot exceeds declaration limit');
      const declaration = item.declarations[j] as Record<string, unknown>;
      if (
        !declaration ||
        typeof declaration !== 'object' ||
        !validText(declaration.holderId, MAX_ID_LENGTH) ||
        !validText(declaration.yearRange, 64)
      )
        return fail('invalid-observation', 'Invalid declaration');
      const source = declaration.source as Record<string, unknown> | null;
      if (
        !source ||
        typeof source !== 'object' ||
        !validPath(source.path) ||
        !Number.isSafeInteger(source.line) ||
        (source.line as number) < 1 ||
        !Number.isSafeInteger(source.column) ||
        (source.column as number) < 1
      )
        return fail('invalid-observation', 'Invalid declaration source');
      textUnits +=
        item.path.length +
        declaration.holderId.length +
        declaration.yearRange.length +
        source.path.length;
      if (textUnits > MAX_TOTAL_TEXT_UNITS)
        return fail('resource-limit', 'Snapshot exceeds text limit');
      const location = {
        path: source.path,
        line: source.line as number,
        column: source.column as number,
      };
      const holder = captured.holders.get(declaration.holderId) ?? {
        years: new Set<string>(),
        sources: [],
      };
      holder.years.add(declaration.yearRange);
      holder.sources.push(location);
      captured.holders.set(declaration.holderId, holder);
    }
    for (const holder of captured.holders.values())
      holder.sources.sort((a, b) => cmp(a.path, b.path) || a.line - b.line || a.column - b.column);
    files.set(item.path, captured);
  }
  return { complete: raw.complete, files };
}

/** Compares complete, versioned inventories. Outputs only opaque IDs and source locations. */
export function evaluateReuseCopyrightHolderLoss(
  input: ReuseCopyrightHolderLossInput,
): ReuseCopyrightHolderLossResult {
  if (typeof input !== 'object' || input === null) return fail('invalid-input', 'Invalid input');
  const provenance = readProvenance(input.provenance);
  const before = captureSnapshot(input.before);
  const after = captureSnapshot(input.after);
  const paths = [...before.files.keys()].filter((path) => after.files.has(path)).sort(cmp);
  const diagnostics: ReuseCopyrightHolderLossDiagnostic[] = [];
  let partialHolderLosses = 0;
  let removedNotices = 0;
  let changedYearRanges = 0;
  let unknownFiles = 0;
  for (const path of paths) {
    const oldFile = before.files.get(path)!;
    const newFile = after.files.get(path)!;
    if (!before.complete || !after.complete) {
      unknownFiles++;
      continue;
    }
    const oldIds = [...oldFile.holders.keys()].sort(cmp);
    const newIds = [...newFile.holders.keys()].sort(cmp);
    if (oldIds.length && !newIds.length) {
      diagnostics.push({ code: 'notice_removed', path });
      removedNotices++;
      continue;
    }
    if (oldIds.length && newIds.length) {
      for (const holderId of oldIds) {
        const oldHolder = oldFile.holders.get(holderId)!;
        const newHolder = newFile.holders.get(holderId);
        if (!newHolder) {
          diagnostics.push({
            code: 'holder_lost_partial',
            path,
            holderId,
            beforeSources: oldHolder.sources,
          });
          partialHolderLosses++;
        } else if (
          [...oldHolder.years].sort(cmp).join('\0') !== [...newHolder.years].sort(cmp).join('\0')
        ) {
          diagnostics.push({
            code: 'year_range_changed',
            path,
            holderId,
            beforeSources: oldHolder.sources,
            afterSources: newHolder.sources,
            beforeYearRanges: [...oldHolder.years].sort(cmp),
            afterYearRanges: [...newHolder.years].sort(cmp),
          });
          changedYearRanges++;
        }
      }
    }
  }
  diagnostics.sort(
    (a, b) => cmp(a.path, b.path) || cmp(a.code, b.code) || cmp(a.holderId ?? '', b.holderId ?? ''),
  );
  const complete = before.complete && after.complete;
  return {
    validatorVersion: REUSE_COPYRIGHT_HOLDER_LOSS_VERSION,
    provenance,
    evidenceLevel: provenance.origin === 'executed' ? 'static_tool' : 'model_inferred',
    complete,
    summary: {
      comparedFiles: paths.length,
      partialHolderLosses,
      removedNotices,
      changedYearRanges,
      unknownFiles,
    },
    diagnostics: diagnostics.slice(0, MAX_DIAGNOSTICS),
    totalDiagnostics: diagnostics.length,
    diagnosticsTruncated: diagnostics.length > MAX_DIAGNOSTICS,
  };
}
