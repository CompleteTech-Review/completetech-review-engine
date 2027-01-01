/** Offline comparison of caller-extracted localization references and current label observations. */

import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type LineRange,
} from './changed-lines.js';

export const LOCALE_HARDCODED_LABEL_REGRESSION_VERSION = '1.0.0';

export type LabelAttribute = 'aria-label' | 'aria-description' | 'title' | 'text';
export type CurrentLabelKind = 'literal' | 'localized' | 'dynamic' | 'identifier' | 'missing';
export type LabelContext = 'accessible_label' | 'visible_text';

export interface LabelSourcePosition {
  readonly line: number;
  readonly column: number;
}

export interface LabelSourceRange {
  readonly start: LabelSourcePosition;
  readonly end: LabelSourcePosition;
}

export interface PriorLabelReference {
  readonly elementId: string;
  readonly attribute: LabelAttribute;
  readonly translationId: string;
}

export interface CurrentLabelObservation {
  readonly elementId: string;
  readonly attribute: LabelAttribute;
  readonly file: string;
  readonly range: LabelSourceRange;
  readonly kind: CurrentLabelKind;
  readonly text?: string;
  readonly translationId?: string;
}

export interface LocaleLabelRegressionInput {
  readonly changedFiles: readonly ChangedFile[];
  readonly priorComplete: boolean;
  readonly currentComplete: boolean;
  readonly priorReferences: readonly PriorLabelReference[];
  readonly currentObservations: readonly CurrentLabelObservation[];
}

export interface LocaleLabelRegressionDiagnostic {
  readonly code: 'hardcoded-label-replacement';
  readonly elementId: string;
  readonly translationId: string;
  readonly attribute: LabelAttribute;
  readonly file: string;
  readonly range: LabelSourceRange;
  readonly context: LabelContext;
  readonly matchedLines: readonly LineRange[];
}

export interface LocaleLabelRegressionResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly complete: boolean;
  readonly diagnostics: readonly LocaleLabelRegressionDiagnostic[];
}

const attributes = new Set<LabelAttribute>(['aria-label', 'aria-description', 'title', 'text']);
const kinds = new Set<CurrentLabelKind>([
  'literal',
  'localized',
  'dynamic',
  'identifier',
  'missing',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function readRange(value: unknown): LabelSourceRange {
  if (!isRecord(value) || !isRecord(value.start) || !isRecord(value.end))
    throw new Error('invalid range');
  const readPosition = (position: Record<string, unknown>): LabelSourcePosition => {
    const { line, column } = position;
    if (
      !Number.isSafeInteger(line) ||
      (line as number) < 1 ||
      (line as number) > 1_000_000 ||
      !Number.isSafeInteger(column) ||
      (column as number) < 1 ||
      (column as number) > 1_000_000
    ) {
      throw new Error('invalid range');
    }
    return { line: line as number, column: column as number };
  };
  const start = readPosition(value.start);
  const end = readPosition(value.end);
  if (end.line < start.line || (end.line === start.line && end.column < start.column))
    throw new Error('invalid range');
  return { start, end };
}

/** Reports only a current literal on a changed line that replaced a prior localized reference. */
export function detectHardcodedLabelRegressions(
  input: LocaleLabelRegressionInput,
): LocaleLabelRegressionResult {
  if (
    !isRecord(input) ||
    !Array.isArray(input.priorReferences) ||
    !Array.isArray(input.currentObservations)
  ) {
    throw new Error('invalid input');
  }
  if (typeof input.priorComplete !== 'boolean' || typeof input.currentComplete !== 'boolean')
    throw new Error('invalid input');
  const complete = input.priorComplete && input.currentComplete;
  if (!complete) {
    return {
      validatorVersion: LOCALE_HARDCODED_LABEL_REGRESSION_VERSION,
      evidenceLevel: 'static_tool',
      complete: false,
      diagnostics: [],
    };
  }

  const changed = indexChangedLines(input.changedFiles);
  const refs = new Map<string, string>();
  for (const ref of input.priorReferences) {
    if (
      !isRecord(ref) ||
      typeof ref.elementId !== 'string' ||
      ref.elementId.length === 0 ||
      typeof ref.translationId !== 'string' ||
      ref.translationId.length === 0 ||
      !attributes.has(ref.attribute as LabelAttribute)
    ) {
      throw new Error('invalid prior reference');
    }
    const key = `${ref.elementId}\0${ref.attribute}`;
    const existing = refs.get(key);
    if (existing !== undefined && existing !== ref.translationId)
      throw new Error('ambiguous prior reference');
    refs.set(key, ref.translationId);
  }

  const found = new Map<string, LocaleLabelRegressionDiagnostic>();
  for (const observation of input.currentObservations) {
    if (
      !isRecord(observation) ||
      typeof observation.elementId !== 'string' ||
      observation.elementId.length === 0 ||
      typeof observation.file !== 'string' ||
      repositoryRelativePath(observation.file, 'invalid_input') !== observation.file ||
      !attributes.has(observation.attribute as LabelAttribute) ||
      !kinds.has(observation.kind as CurrentLabelKind)
    )
      throw new Error('invalid observation');
    const range = readRange(observation.range);
    const key = `${observation.elementId}\0${observation.attribute}`;
    const translationId = refs.get(key);
    if (
      translationId === undefined ||
      observation.kind !== 'literal' ||
      typeof observation.text !== 'string' ||
      observation.text.trim().length === 0
    )
      continue;
    const changedRanges = changed.get(observation.file);
    if (!changedRanges) continue;
    const matchedLines = changedRanges.flatMap((lineRange) => {
      const start = Math.max(lineRange.start, range.start.line);
      const end = Math.min(lineRange.end, range.end.line);
      return start <= end ? [{ start, end }] : [];
    });
    if (matchedLines.length === 0) continue;
    const context: LabelContext =
      observation.attribute === 'text' ? 'visible_text' : 'accessible_label';
    const diagnostic: LocaleLabelRegressionDiagnostic = {
      code: 'hardcoded-label-replacement',
      elementId: observation.elementId,
      translationId,
      attribute: observation.attribute as LabelAttribute,
      file: observation.file,
      range,
      context,
      matchedLines,
    };
    const diagnosticKey = `${key}\0${observation.file}\0${range.start.line}\0${range.start.column}\0${range.end.line}\0${range.end.column}`;
    found.set(diagnosticKey, diagnostic);
  }
  const diagnostics = [...found.values()].sort(
    (a, b) =>
      compareText(a.file, b.file) ||
      a.range.start.line - b.range.start.line ||
      a.range.start.column - b.range.start.column ||
      compareText(a.elementId, b.elementId) ||
      compareText(a.attribute, b.attribute),
  );
  return {
    validatorVersion: LOCALE_HARDCODED_LABEL_REGRESSION_VERSION,
    evidenceLevel: 'static_tool',
    complete: true,
    diagnostics,
  };
}
