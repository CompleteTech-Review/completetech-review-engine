/** Compares caller-normalized repeated offset pagination schedules for newly introduced gaps between consecutive requested windows; it does not inspect code, access databases, or claim actual missing rows. */
import type {
  LoopQueryOffsetWorkInput,
  LoopQueryOffsetWorkSite,
  LoopQueryOffsetWorkSnapshot,
  OffsetPaginationStrategy,
} from './loop-query-offset-work.js';

export const LOOP_QUERY_PAGINATION_GAPS_VERSION = '1.0.0';

export interface SkippedInterval {
  /** Inclusive start offset of the first skipped interval. */
  readonly start: string;
  /** Exclusive end offset of the first skipped interval. */
  readonly end: string;
  /** Number of skipped positions in this interval (end - start). */
  readonly length: string;
}

export interface OffsetGapLocation {
  readonly file: string;
  readonly line: number;
  readonly iterations: string;
  readonly pageSize: number;
  readonly startOffset: number;
  readonly offsetStep: number;
  readonly gapCount: string;
  readonly totalSkippedPositions: string;
  readonly firstSkippedInterval: SkippedInterval | null;
}

export type LoopQueryPaginationGapDiagnostic =
  | {
      readonly code: 'pagination-gap-introduced';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: OffsetGapLocation;
      readonly after: OffsetGapLocation;
      readonly evidenceLevel: 'model_inferred';
      readonly patternBasis: 'inferred_request_pattern';
    }
  | {
      readonly code: 'missing-bounds';
      readonly reason: 'missing-loop-bound' | 'unknown-calls-per-iteration';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly beforeFile: string;
      readonly beforeLine: number;
      readonly afterFile: string;
      readonly afterLine: number;
      readonly evidenceLevel: 'model_inferred';
      readonly patternBasis: 'inferred_request_pattern';
    }
  | {
      readonly code: 'incomparable-strategy';
      readonly reason: 'non-offset-strategy';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly beforeStrategy: OffsetPaginationStrategy['kind'];
      readonly afterStrategy: OffsetPaginationStrategy['kind'];
      readonly evidenceLevel: 'model_inferred';
      readonly patternBasis: 'inferred_request_pattern';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const LOOP_DEPTH_LIMIT = 256;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function toCheckedNonNegativeBigInt(value: number, label: string): bigint {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`invalid ${label}`);
  }
  return BigInt(value);
}

function checkedNonNegativeSub(left: bigint, right: bigint): bigint {
  if (left < right) {
    throw new Error('checked arithmetic underflow');
  }
  return left - right;
}

function normalizePagination(value: unknown): OffsetPaginationStrategy {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid loop query pagination strategy');
  const candidate = value as {
    readonly kind?: unknown;
    readonly pageSize?: unknown;
    readonly startOffset?: unknown;
    readonly offsetStep?: unknown;
  };
  if (candidate.kind === 'offset') {
    if (
      typeof candidate.pageSize !== 'number' ||
      !Number.isSafeInteger(candidate.pageSize) ||
      candidate.pageSize < 1
    )
      throw new Error('invalid offset pagination page size');
    if (
      typeof candidate.startOffset !== 'number' ||
      !Number.isSafeInteger(candidate.startOffset) ||
      candidate.startOffset < 0
    )
      throw new Error('invalid offset pagination start offset');
    if (
      typeof candidate.offsetStep !== 'number' ||
      !Number.isSafeInteger(candidate.offsetStep) ||
      candidate.offsetStep < 0
    )
      throw new Error('invalid offset pagination step');
    return {
      kind: 'offset',
      pageSize: candidate.pageSize,
      startOffset: candidate.startOffset,
      offsetStep: candidate.offsetStep,
    };
  }
  if (candidate.kind === 'cursor' || candidate.kind === 'unknown') {
    if (
      candidate.pageSize !== undefined ||
      candidate.startOffset !== undefined ||
      candidate.offsetStep !== undefined
    )
      throw new Error('unexpected offset fields for non-offset pagination strategy');
    return { kind: candidate.kind };
  }
  throw new Error('invalid loop query pagination strategy');
}

function normalizeSnapshot(
  value: LoopQueryOffsetWorkSnapshot,
): Map<string, LoopQueryOffsetWorkSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query pagination gaps inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query pagination gaps inventory');

  const sites = new Map<string, LoopQueryOffsetWorkSite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      !Array.isArray(site.loopBounds) ||
      site.loopBounds.length > LOOP_DEPTH_LIMIT ||
      site.loopBounds.some(
        (bound: unknown) =>
          bound !== null && (!Number.isSafeInteger(bound) || (bound as number) < 0),
      ) ||
      ![1, 'unknown'].includes(site.callsPerIteration)
    )
      throw new Error('invalid loop query pagination gaps site');

    const pagination = normalizePagination(site.pagination);
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query pagination gaps site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query pagination gaps function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      loopBounds: [...site.loopBounds],
      callsPerIteration: site.callsPerIteration,
      pagination,
    });
  }
  return sites;
}

function iterationProduct(loopBounds: readonly (number | null)[]): bigint | null {
  if (loopBounds.some((bound) => bound === null)) return null;
  if (loopBounds.some((bound) => bound === 0)) return 0n;

  let product = 1n;
  for (const bound of loopBounds) {
    if (bound === null) return null;
    product *= toCheckedNonNegativeBigInt(bound, 'loop bound');
  }
  return product;
}

interface ComputedGapSummary {
  readonly hasGap: boolean;
  readonly location: OffsetGapLocation;
}

function analyzeOffsetGaps(
  site: LoopQueryOffsetWorkSite,
  pagination: Extract<OffsetPaginationStrategy, { readonly kind: 'offset' }>,
  iterations: bigint,
): ComputedGapSummary {
  const pageSize = toCheckedNonNegativeBigInt(pagination.pageSize, 'page size');
  const startOffset = toCheckedNonNegativeBigInt(pagination.startOffset, 'start offset');
  const offsetStep = toCheckedNonNegativeBigInt(pagination.offsetStep, 'offset step');

  if (iterations <= 1n || offsetStep <= pageSize) {
    return {
      hasGap: false,
      location: {
        file: site.file,
        line: site.line,
        iterations: iterations.toString(),
        pageSize: pagination.pageSize,
        startOffset: pagination.startOffset,
        offsetStep: pagination.offsetStep,
        gapCount: '0',
        totalSkippedPositions: '0',
        firstSkippedInterval: null,
      },
    };
  }

  const gapCount = checkedNonNegativeSub(iterations, 1n);
  const gapWidth = checkedNonNegativeSub(offsetStep, pageSize);
  const totalSkipped = gapCount * gapWidth;
  const firstGapStart = startOffset + pageSize;
  const firstGapEnd = startOffset + offsetStep;

  return {
    hasGap: true,
    location: {
      file: site.file,
      line: site.line,
      iterations: iterations.toString(),
      pageSize: pagination.pageSize,
      startOffset: pagination.startOffset,
      offsetStep: pagination.offsetStep,
      gapCount: gapCount.toString(),
      totalSkippedPositions: totalSkipped.toString(),
      firstSkippedInterval: {
        start: firstGapStart.toString(),
        end: firstGapEnd.toString(),
        length: gapWidth.toString(),
      },
    },
  };
}

/** Caller establishes identity stability, complete control flow and normalized pagination schedules. */
export function compareLoopQueryPaginationGaps(input: LoopQueryOffsetWorkInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PAGINATION_GAPS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly patternBasis: 'inferred_request_pattern';
  readonly diagnostics: readonly LoopQueryPaginationGapDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query pagination gaps input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_PAGINATION_GAPS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryPaginationGapDiagnostic[] = [];
  let hasInconclusiveSite = false;

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;

    if (previous.pagination.kind !== 'offset' || current.pagination.kind !== 'offset') {
      hasInconclusiveSite = true;
      diagnostics.push({
        code: 'incomparable-strategy',
        reason: 'non-offset-strategy',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        beforeStrategy: previous.pagination.kind,
        afterStrategy: current.pagination.kind,
        evidenceLevel: 'model_inferred',
        patternBasis: 'inferred_request_pattern',
      });
      continue;
    }

    if (previous.callsPerIteration !== 1 || current.callsPerIteration !== 1) {
      hasInconclusiveSite = true;
      diagnostics.push({
        code: 'missing-bounds',
        reason: 'unknown-calls-per-iteration',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        beforeFile: previous.file,
        beforeLine: previous.line,
        afterFile: current.file,
        afterLine: current.line,
        evidenceLevel: 'model_inferred',
        patternBasis: 'inferred_request_pattern',
      });
      continue;
    }

    const beforeIterations = iterationProduct(previous.loopBounds);
    const afterIterations = iterationProduct(current.loopBounds);
    if (beforeIterations === null || afterIterations === null) {
      hasInconclusiveSite = true;
      diagnostics.push({
        code: 'missing-bounds',
        reason: 'missing-loop-bound',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        beforeFile: previous.file,
        beforeLine: previous.line,
        afterFile: current.file,
        afterLine: current.line,
        evidenceLevel: 'model_inferred',
        patternBasis: 'inferred_request_pattern',
      });
      continue;
    }

    const beforeSummary = analyzeOffsetGaps(previous, previous.pagination, beforeIterations);
    const afterSummary = analyzeOffsetGaps(current, current.pagination, afterIterations);
    if (beforeSummary.hasGap || !afterSummary.hasGap) continue;

    diagnostics.push({
      code: 'pagination-gap-introduced',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: beforeSummary.location,
      after: afterSummary.location,
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_PAGINATION_GAPS_VERSION,
    status: hasInconclusiveSite ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    patternBasis: 'inferred_request_pattern',
    diagnostics,
  };
}
