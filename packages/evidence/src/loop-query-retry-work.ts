/** Quantifies caller-normalized retry-scope replay work; it does not inspect or execute code. */
export const LOOP_QUERY_RETRY_WORK_VERSION = '1.0.0';

export type LoopQueryRetryMultiplicity = 'unknown' | 'single' | 'repeated';

export type LoopQueryRetryScope = 'batch' | 'loop' | 'unknown';

export interface LoopQueryRetryWorkSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQueryRetryMultiplicity;
  /** Explicit fixed maximum items per batch request, or null when unresolved. */
  readonly batchSize: number | null;
  /** Whether retries repeat one batch request or replay the enclosing loop. */
  readonly retryScope: LoopQueryRetryScope;
  /** Maximum attempts including the first attempt, or null when unresolved. */
  readonly maxAttempts: number | null;
}

export interface LoopQueryRetryWorkSnapshot {
  /** False when control flow or site inventory is incomplete. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryRetryWorkSite[];
}

export interface LoopQueryRetryWorkInput {
  readonly before: LoopQueryRetryWorkSnapshot;
  readonly after: LoopQueryRetryWorkSnapshot;
  /** Item count supplied for both revisions, or null when unknown. */
  readonly itemCount: number | null;
  /** 1-based index of the single failing batch (earlier batches succeed), or null when unknown. */
  readonly failingBatchIndex: number | null;
}

interface RetryWorkLocation {
  readonly file: string;
  readonly line: number;
  readonly batchSize: number;
  readonly retryScope: 'batch' | 'loop';
  readonly maxAttempts: number;
  /** Exact total dispatched read calls through final success as a base-10 integer string. */
  readonly calls: string;
}

export type LoopQueryRetryWorkDiagnostic =
  | {
      readonly code: 'retry-replay-work-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly itemCount: number;
      readonly batchCount: string;
      readonly failingBatchIndex: number;
      readonly before: RetryWorkLocation;
      readonly after: RetryWorkLocation;
      /** Exact extra dispatched read calls from whole-loop replay as a base-10 integer string. */
      readonly excessCalls: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;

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

function normalizeSnapshot(value: LoopQueryRetryWorkSnapshot): Map<string, LoopQueryRetryWorkSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query retry work inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query retry work inventory');

  const sites = new Map<string, LoopQueryRetryWorkSite>();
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
      (site.batchSize !== null && (!Number.isSafeInteger(site.batchSize) || site.batchSize < 1)) ||
      !['batch', 'loop', 'unknown'].includes(site.retryScope) ||
      (site.maxAttempts !== null &&
        (!Number.isSafeInteger(site.maxAttempts) || site.maxAttempts < 1))
    )
      throw new Error('invalid loop query retry work site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query retry work site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query retry work function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      batchSize: site.batchSize,
      retryScope: site.retryScope,
      maxAttempts: site.maxAttempts,
    });
  }
  return sites;
}

function batchCountFor(itemCount: number, batchSize: number): bigint {
  if (itemCount === 0) return 0n;
  const items = BigInt(itemCount);
  const size = BigInt(batchSize);
  return (items + size - 1n) / size;
}

function callsForScope(
  batchCount: bigint,
  retryScope: 'batch' | 'loop',
  maxAttempts: number,
  failingBatchIndex: number,
): bigint {
  const retries = BigInt(maxAttempts) - 1n;
  if (retryScope === 'batch') return batchCount + retries;
  return retries * BigInt(failingBatchIndex) + batchCount;
}

function inconclusiveResult() {
  return {
    validatorVersion: LOOP_QUERY_RETRY_WORK_VERSION as typeof LOOP_QUERY_RETRY_WORK_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Caller establishes identity stability, complete control flow, batch sizes and retry scope. */
export function compareLoopQueryRetryWork(input: LoopQueryRetryWorkInput): {
  readonly validatorVersion: typeof LOOP_QUERY_RETRY_WORK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryRetryWorkDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query retry work input');
  if (input.itemCount !== null && (!Number.isSafeInteger(input.itemCount) || input.itemCount < 0))
    throw new Error('invalid loop query retry work item count');
  if (
    input.failingBatchIndex !== null &&
    (!Number.isSafeInteger(input.failingBatchIndex) || input.failingBatchIndex < 1)
  )
    throw new Error('impossible loop query retry work failing batch index');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (
    !input.before.complete ||
    !input.after.complete ||
    input.itemCount === null ||
    input.failingBatchIndex === null
  )
    return inconclusiveResult();

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryRetryWorkDiagnostic[] = [];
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
    if (
      previous.batchSize === null ||
      current.batchSize === null ||
      previous.retryScope === 'unknown' ||
      current.retryScope === 'unknown' ||
      previous.maxAttempts === null ||
      current.maxAttempts === null
    )
      return inconclusiveResult();

    const beforeBatchCount = batchCountFor(input.itemCount, previous.batchSize);
    const afterBatchCount = batchCountFor(input.itemCount, current.batchSize);
    const failingIndex = BigInt(input.failingBatchIndex);
    if (failingIndex > beforeBatchCount || failingIndex > afterBatchCount)
      throw new Error('impossible loop query retry work failing batch index');

    if (previous.batchSize !== current.batchSize || previous.maxAttempts !== current.maxAttempts)
      return inconclusiveResult();

    if (previous.retryScope !== 'batch' || current.retryScope !== 'loop') continue;

    const beforeCalls = callsForScope(
      beforeBatchCount,
      previous.retryScope,
      previous.maxAttempts,
      input.failingBatchIndex,
    );
    const afterCalls = callsForScope(
      afterBatchCount,
      current.retryScope,
      current.maxAttempts,
      input.failingBatchIndex,
    );
    const excessCalls = afterCalls - beforeCalls;
    if (excessCalls <= 0n) continue;

    diagnostics.push({
      code: 'retry-replay-work-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      itemCount: input.itemCount,
      batchCount: afterBatchCount.toString(),
      failingBatchIndex: input.failingBatchIndex,
      before: {
        file: previous.file,
        line: previous.line,
        batchSize: previous.batchSize,
        retryScope: previous.retryScope,
        maxAttempts: previous.maxAttempts,
        calls: beforeCalls.toString(),
      },
      after: {
        file: current.file,
        line: current.line,
        batchSize: current.batchSize,
        retryScope: current.retryScope,
        maxAttempts: current.maxAttempts,
        calls: afterCalls.toString(),
      },
      excessCalls: excessCalls.toString(),
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_RETRY_WORK_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
