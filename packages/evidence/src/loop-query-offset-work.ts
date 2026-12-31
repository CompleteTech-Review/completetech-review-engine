/** Compares caller-normalized repeated offset pagination schedules; it does not inspect code or execute queries. */
export const LOOP_QUERY_OFFSET_WORK_VERSION = '1.0.0';

export type LoopQueryOffsetWorkMultiplicity = 'unknown' | 'single' | 'repeated';

export type OffsetPaginationStrategy =
  | {
      readonly kind: 'offset';
      /** Fixed page size requested on each iteration (positive safe integer). */
      readonly pageSize: number;
      /** Nonnegative initial offset for iteration 0: offset(i) = startOffset + i * offsetStep. */
      readonly startOffset: number;
      /** Nonnegative linear step added per iteration (0 for constant offset). */
      readonly offsetStep: number;
    }
  | { readonly kind: 'cursor' }
  | { readonly kind: 'unknown' };

export interface LoopQueryOffsetWorkSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this query site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQueryOffsetWorkMultiplicity;
  /** One explicit upper bound per enclosing loop, from outermost to innermost. */
  readonly loopBounds: readonly (number | null)[];
  /** Only exactly one call per iteration is comparable. */
  readonly callsPerIteration: 1 | 'unknown';
  /** Caller-normalized pagination strategy for this query site. */
  readonly pagination: OffsetPaginationStrategy;
}

export interface LoopQueryOffsetWorkSnapshot {
  /** False when control flow or site inventory is incomplete. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryOffsetWorkSite[];
}

export interface LoopQueryOffsetWorkInput {
  readonly before: LoopQueryOffsetWorkSnapshot;
  readonly after: LoopQueryOffsetWorkSnapshot;
}

interface OffsetWorkLocation {
  readonly file: string;
  readonly line: number;
  readonly iterations: string;
  readonly pageSize: number;
  readonly startOffset: number;
  readonly offsetStep: number;
  readonly requestedRows: string;
  readonly cumulativeRequestedSkips: string;
}

export type LoopQueryOffsetWorkDiagnostic =
  | {
      readonly code: 'offset-work-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: OffsetWorkLocation;
      readonly after: OffsetWorkLocation;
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
      readonly reason: 'non-offset-strategy' | 'requested-row-count-changed';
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
    throw new Error('invalid loop query offset work inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query offset work inventory');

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
      throw new Error('invalid loop query offset work site');

    const pagination = normalizePagination(site.pagination);
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query offset work site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query offset work function identity');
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
    product *= BigInt(bound);
  }
  return product;
}

function cumulativeSkips(iterations: bigint, startOffset: number, offsetStep: number): bigint {
  if (iterations === 0n) return 0n;
  const start = BigInt(startOffset);
  const step = BigInt(offsetStep);
  return iterations * start + (step * iterations * (iterations - 1n)) / 2n;
}

/** Caller establishes identity stability, complete control flow and normalized pagination schedules. */
export function compareLoopQueryOffsetWork(input: LoopQueryOffsetWorkInput): {
  readonly validatorVersion: typeof LOOP_QUERY_OFFSET_WORK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly patternBasis: 'inferred_request_pattern';
  readonly diagnostics: readonly LoopQueryOffsetWorkDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query offset work input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_OFFSET_WORK_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryOffsetWorkDiagnostic[] = [];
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

    const beforeRequestedRows = beforeIterations * BigInt(previous.pagination.pageSize);
    const afterRequestedRows = afterIterations * BigInt(current.pagination.pageSize);
    if (beforeRequestedRows !== afterRequestedRows) {
      hasInconclusiveSite = true;
      diagnostics.push({
        code: 'incomparable-strategy',
        reason: 'requested-row-count-changed',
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

    const beforeSkips = cumulativeSkips(
      beforeIterations,
      previous.pagination.startOffset,
      previous.pagination.offsetStep,
    );
    const afterSkips = cumulativeSkips(
      afterIterations,
      current.pagination.startOffset,
      current.pagination.offsetStep,
    );
    if (afterSkips <= beforeSkips) continue;

    diagnostics.push({
      code: 'offset-work-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        iterations: beforeIterations.toString(),
        pageSize: previous.pagination.pageSize,
        startOffset: previous.pagination.startOffset,
        offsetStep: previous.pagination.offsetStep,
        requestedRows: beforeRequestedRows.toString(),
        cumulativeRequestedSkips: beforeSkips.toString(),
      },
      after: {
        file: current.file,
        line: current.line,
        iterations: afterIterations.toString(),
        pageSize: current.pagination.pageSize,
        startOffset: current.pagination.startOffset,
        offsetStep: current.pagination.offsetStep,
        requestedRows: afterRequestedRows.toString(),
        cumulativeRequestedSkips: afterSkips.toString(),
      },
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_OFFSET_WORK_VERSION,
    status: hasInconclusiveSite ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    patternBasis: 'inferred_request_pattern',
    diagnostics,
  };
}
