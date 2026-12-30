/**
 * Privacy-preserving summary of already normalized Presidio span observations.
 * This boundary does not scan text, authenticate the caller, or verify analysis
 * provenance. Callers must authorize the output and bind the supplied revision
 * and length to the reviewed output before calling it.
 */
export const PRESIDIO_OUTPUT_SUMMARY_VERSION = '1.0.0';

const MAX_AUTHORIZED_OUTPUT_IDS = 1000;
const MAX_SPANS = 10000;
const MAX_ENTITY_LENGTH = 128;
const MAX_OUTPUT_ID_LENGTH = 128;
const MAX_REVISION_LENGTH = 128;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/;

export type PresidioCoordinateSystem = 'utf16_code_unit' | 'unicode_code_point' | 'utf8_byte';
export type PresidioAnalysisState = 'missing' | 'incomplete' | 'completed';

export interface PresidioOutputSpan {
  readonly entity: string;
  readonly start: number;
  readonly end: number;
}

export interface PresidioOutputSummaryInput {
  readonly authorizedOutputIds: readonly string[];
  readonly outputId: string;
  readonly reviewedRevision: string;
  readonly analysisRevision: string;
  readonly coordinateSystem: PresidioCoordinateSystem;
  readonly characterLength: number;
  readonly analysis?: {
    readonly state: 'incomplete' | 'completed';
    readonly spans: readonly PresidioOutputSpan[];
  };
}

export interface PresidioEntitySpanCount {
  readonly entity: string;
  readonly count: number;
}

export interface PresidioOutputSummary {
  readonly summaryVersion: typeof PRESIDIO_OUTPUT_SUMMARY_VERSION;
  readonly outputId: string;
  readonly reviewedRevision: string;
  readonly coordinateSystem: PresidioCoordinateSystem;
  readonly characterLength: number;
  readonly analysisState: PresidioAnalysisState;
  readonly entityCounts: readonly PresidioEntitySpanCount[];
  readonly evidenceLevel: 'model_inferred';
  readonly evidence: { readonly source: 'model'; readonly tier: 0 };
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown, maxLength = MAX_ENTITY_LENGTH): value is string {
  return typeof value === 'string' && value.length <= maxLength && IDENTIFIER_PATTERN.test(value);
}

function isCoordinateSystem(value: unknown): value is PresidioCoordinateSystem {
  return value === 'utf16_code_unit' || value === 'unicode_code_point' || value === 'utf8_byte';
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Summarizes only entity identifiers and validated offsets; span text is never copied. */
export function summarizePresidioOutput(input: PresidioOutputSummaryInput): PresidioOutputSummary {
  if (
    !isRecord(input) ||
    !Array.isArray(input.authorizedOutputIds) ||
    input.authorizedOutputIds.length < 1 ||
    input.authorizedOutputIds.length > MAX_AUTHORIZED_OUTPUT_IDS ||
    !isIdentifier(input.outputId, MAX_OUTPUT_ID_LENGTH) ||
    !isIdentifier(input.reviewedRevision, MAX_REVISION_LENGTH) ||
    !isIdentifier(input.analysisRevision, MAX_REVISION_LENGTH) ||
    input.analysisRevision !== input.reviewedRevision ||
    !isCoordinateSystem(input.coordinateSystem) ||
    typeof input.characterLength !== 'number' ||
    !Number.isSafeInteger(input.characterLength) ||
    input.characterLength < 0
  ) {
    invalid();
  }

  const authorized = new Set<string>();
  for (let i = 0; i < input.authorizedOutputIds.length; i++) {
    if (!Object.hasOwn(input.authorizedOutputIds, i)) invalid();
    const id = input.authorizedOutputIds[i];
    if (!isIdentifier(id, MAX_OUTPUT_ID_LENGTH)) invalid();
    authorized.add(id);
  }
  if (!authorized.has(input.outputId)) invalid();

  let analysisState: PresidioAnalysisState = 'missing';
  const counts = new Map<string, Set<string>>();
  if (input.analysis !== undefined) {
    const analysis = input.analysis;
    if (
      !isRecord(analysis) ||
      (analysis.state !== 'incomplete' && analysis.state !== 'completed') ||
      !Array.isArray(analysis.spans) ||
      analysis.spans.length > MAX_SPANS
    ) {
      invalid();
    }
    analysisState = analysis.state;
    for (let i = 0; i < analysis.spans.length; i++) {
      if (!Object.hasOwn(analysis.spans, i)) invalid();
      const span = analysis.spans[i];
      if (
        !isRecord(span) ||
        !isIdentifier(span.entity) ||
        typeof span.start !== 'number' ||
        !Number.isSafeInteger(span.start) ||
        typeof span.end !== 'number' ||
        !Number.isSafeInteger(span.end) ||
        span.start < 0 ||
        span.end <= span.start ||
        span.end > input.characterLength
      ) {
        invalid();
      }
      let offsets = counts.get(span.entity);
      if (!offsets) {
        offsets = new Set<string>();
        counts.set(span.entity, offsets);
      }
      offsets.add(`${span.start}:${span.end}`);
    }
  }

  return {
    summaryVersion: PRESIDIO_OUTPUT_SUMMARY_VERSION,
    outputId: input.outputId,
    reviewedRevision: input.reviewedRevision,
    coordinateSystem: input.coordinateSystem,
    characterLength: input.characterLength,
    analysisState,
    entityCounts: [...counts]
      .map(([entity, offsets]) => ({ entity, count: offsets.size }))
      .sort((a, b) => compareCodeUnits(a.entity, b.entity)),
    evidenceLevel: 'model_inferred',
    evidence: { source: 'model', tier: 0 },
  };
}
