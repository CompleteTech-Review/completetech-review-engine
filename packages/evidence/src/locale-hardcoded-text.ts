/**
 * Offline detection of hardcoded visible text from caller-extracted literal
 * observations in reviewed UI files. Attributes observations using changed-lines
 * and emits deterministic location and diagnostic codes without copying literal
 * strings. Performs no framework parsing, language guessing, translation, or I/O.
 */

import {
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
  type LineRange,
} from './changed-lines.js';

export const LOCALE_HARDCODED_TEXT_VERSION = '1.0.0';

export const LOCALE_HARDCODED_TEXT_LIMITS = {
  maxObservations: 10_000,
  maxFilePathLength: 1024,
  maxTextLength: 10_000,
  maxTotalTextCharacters: 1_000_000,
  maxDiagnostics: 20_000,
  maxLine: 1_000_000,
  maxColumn: 1_000_000,
} as const;

export type LiteralUsageContext =
  'ui_text' | 'accessible_label' | 'user_message' | 'identifier' | 'unknown';

export type ConfirmedLiteralContext = 'ui_text' | 'accessible_label' | 'user_message';

export type HardcodedTextDiagnosticCode = 'hardcoded-visible-text' | 'hardcoded-accessible-label';

export type UnresolvedTextDiagnosticCode = 'unresolved-text-context';

export interface SourcePosition {
  readonly line: number;
  readonly column: number;
}

export interface SourceRange {
  readonly start: SourcePosition;
  readonly end: SourcePosition;
}

export interface HardcodedTextObservation {
  readonly file: string;
  readonly range: SourceRange;
  readonly text: string;
  readonly context: LiteralUsageContext;
  readonly localized: boolean;
}

export interface LocaleHardcodedTextInput {
  readonly changedFiles: readonly ChangedFile[];
  readonly observations: readonly HardcodedTextObservation[];
}

export interface HardcodedTextDiagnostic {
  readonly code: HardcodedTextDiagnosticCode;
  readonly file: string;
  readonly range: SourceRange;
  readonly context: ConfirmedLiteralContext;
  readonly matchedLines: readonly LineRange[];
}

export interface UnresolvedTextObservation {
  readonly code: UnresolvedTextDiagnosticCode;
  readonly file: string;
  readonly range: SourceRange;
  readonly context: 'unknown';
  readonly matchedLines: readonly LineRange[];
}

export interface LocaleHardcodedTextResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly HardcodedTextDiagnostic[];
  readonly unresolved: readonly UnresolvedTextObservation[];
}

const VALID_CONTEXTS = new Set<string>([
  'ui_text',
  'accessible_label',
  'user_message',
  'identifier',
  'unknown',
]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readDataProperty(obj: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);
  if (!descriptor || !('value' in descriptor)) throw new Error('invalid input');
  return descriptor.value;
}

function assertNoSymbols(obj: object): void {
  if (Object.getOwnPropertySymbols(obj).length > 0) throw new Error('invalid input');
}

function readPosition(raw: unknown): SourcePosition {
  if (!isPlainObject(raw)) throw new Error('invalid range');
  assertNoSymbols(raw);
  const line = readDataProperty(raw, 'line');
  const column = readDataProperty(raw, 'column');
  if (
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    line > LOCALE_HARDCODED_TEXT_LIMITS.maxLine ||
    typeof column !== 'number' ||
    !Number.isSafeInteger(column) ||
    column < 1 ||
    column > LOCALE_HARDCODED_TEXT_LIMITS.maxColumn
  ) {
    throw new Error('invalid range');
  }
  return Object.freeze({ line, column });
}

function readRange(raw: unknown): SourceRange {
  if (!isPlainObject(raw)) throw new Error('invalid range');
  assertNoSymbols(raw);
  const start = readPosition(readDataProperty(raw, 'start'));
  const end = readPosition(readDataProperty(raw, 'end'));
  if (end.line < start.line || (end.line === start.line && end.column < start.column)) {
    throw new Error('invalid range');
  }
  return Object.freeze({ start, end });
}

function intersectingRanges(
  changedRanges: readonly LineRange[],
  startLine: number,
  endLine: number,
): readonly LineRange[] {
  let low = 0;
  let high = changedRanges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (changedRanges[mid]!.end < startLine) low = mid + 1;
    else high = mid - 1;
  }
  const matched: LineRange[] = [];
  for (let i = low; i < changedRanges.length; i++) {
    const range = changedRanges[i]!;
    if (range.start > endLine) break;
    const overlapStart = Math.max(range.start, startLine);
    const overlapEnd = Math.min(range.end, endLine);
    if (overlapStart <= overlapEnd) {
      matched.push(Object.freeze({ start: overlapStart, end: overlapEnd }));
    }
  }
  return Object.freeze(matched);
}

function compareByLocation<
  T extends {
    readonly file: string;
    readonly range: SourceRange;
    readonly code: string;
    readonly context: string;
  },
>(a: T, b: T): number {
  return (
    compareStrings(a.file, b.file) ||
    a.range.start.line - b.range.start.line ||
    a.range.start.column - b.range.start.column ||
    a.range.end.line - b.range.end.line ||
    a.range.end.column - b.range.end.column ||
    compareStrings(a.code, b.code) ||
    compareStrings(a.context, b.context)
  );
}

export function detectHardcodedVisibleText(
  input: LocaleHardcodedTextInput,
): LocaleHardcodedTextResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  assertNoSymbols(input);

  const changedFilesRaw = readDataProperty(input, 'changedFiles');
  const observationsRaw = readDataProperty(input, 'observations');
  if (!Array.isArray(observationsRaw)) throw new Error('invalid input');
  if (observationsRaw.length > LOCALE_HARDCODED_TEXT_LIMITS.maxObservations) {
    throw new Error('resource limit');
  }

  const changedIndex = indexChangedLines(changedFilesRaw as readonly ChangedFile[]);

  let totalTextCharacters = 0;
  const confirmed = new Map<string, HardcodedTextDiagnostic>();
  const unresolved = new Map<string, UnresolvedTextObservation>();

  for (let i = 0; i < observationsRaw.length; i++) {
    if (!Object.hasOwn(observationsRaw, i)) throw new Error('invalid input');
    const raw = observationsRaw[i];
    if (!isPlainObject(raw)) throw new Error('invalid input');
    assertNoSymbols(raw);

    const file = readDataProperty(raw, 'file');
    if (
      typeof file !== 'string' ||
      file.length > LOCALE_HARDCODED_TEXT_LIMITS.maxFilePathLength ||
      repositoryRelativePath(file, 'invalid_input') !== file
    ) {
      throw new Error('invalid file path');
    }

    const range = readRange(readDataProperty(raw, 'range'));

    const text = readDataProperty(raw, 'text');
    if (typeof text !== 'string') throw new Error('invalid text');
    if (text.length > LOCALE_HARDCODED_TEXT_LIMITS.maxTextLength) {
      throw new Error('resource limit');
    }
    totalTextCharacters += text.length;
    if (totalTextCharacters > LOCALE_HARDCODED_TEXT_LIMITS.maxTotalTextCharacters) {
      throw new Error('resource limit');
    }

    const context = readDataProperty(raw, 'context');
    if (typeof context !== 'string' || !VALID_CONTEXTS.has(context)) {
      throw new Error('invalid context');
    }

    const localized = readDataProperty(raw, 'localized');
    if (typeof localized !== 'boolean') throw new Error('invalid input');

    if (localized || context === 'identifier' || text.trim().length === 0) continue;

    // Fast path via changed-lines helper: skip files with no changed lines.
    if (matchChange(changedIndex, file, null) === 'unchanged_file') continue;

    const changedRanges = changedIndex.get(file);
    if (!changedRanges) continue;
    const matchedLines = intersectingRanges(changedRanges, range.start.line, range.end.line);
    if (matchedLines.length === 0) continue;

    const key = `${file}\0${range.start.line}\0${range.start.column}\0${range.end.line}\0${range.end.column}\0${context}`;
    if (context === 'unknown') {
      if (!unresolved.has(key)) {
        if (confirmed.size + unresolved.size >= LOCALE_HARDCODED_TEXT_LIMITS.maxDiagnostics) {
          throw new Error('resource limit');
        }
        unresolved.set(key, {
          code: 'unresolved-text-context',
          file,
          range,
          context: 'unknown',
          matchedLines,
        });
      }
      continue;
    }

    const code: HardcodedTextDiagnosticCode =
      context === 'accessible_label' ? 'hardcoded-accessible-label' : 'hardcoded-visible-text';
    if (!confirmed.has(key)) {
      if (confirmed.size + unresolved.size >= LOCALE_HARDCODED_TEXT_LIMITS.maxDiagnostics) {
        throw new Error('resource limit');
      }
      confirmed.set(key, {
        code,
        file,
        range,
        context: context as ConfirmedLiteralContext,
        matchedLines,
      });
    }
  }

  return {
    validatorVersion: LOCALE_HARDCODED_TEXT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics: [...confirmed.values()].sort(compareByLocation),
    unresolved: [...unresolved.values()].sort(compareByLocation),
  };
}
