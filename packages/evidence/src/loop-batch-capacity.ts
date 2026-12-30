import type {
  LoopQueryBatchSite,
  LoopQueryBatchSnapshot,
  QueryBatchMultiplicity,
} from './loop-query-batching.js';

/** Computes item capacity within an explicit per-site call budget; it does not inspect code or predict latency. */
export const LOOP_BATCH_CAPACITY_VERSION = '1.0.0';

export interface LoopBatchCapacityInput {
  readonly before: LoopQueryBatchSnapshot;
  readonly after: LoopQueryBatchSnapshot;
  /** Explicit per-site maximum calls allowed, or null when no budget is supplied. */
  readonly callBudget: number | null;
  /** Optional caller workload item count evaluated in both revisions, or null when unknown. */
  readonly itemCount: number | null;
}

export interface LoopBatchCapacitySide {
  readonly file: string;
  readonly line: number;
  readonly batchSize: number;
  /** Exact decimal string for callBudget * batchSize (may exceed Number.MAX_SAFE_INTEGER). */
  readonly supportedItems: string;
  /** Exact ceiling(itemCount / batchSize), or null when itemCount is null. */
  readonly calls: number | null;
  /** Exact decimal string for supportedItems - itemCount when within budget, '0' when exceeded, or null when itemCount is null. */
  readonly spareItems: string | null;
  readonly exceedsBudget: boolean | null;
}

export interface LoopBatchCapacityComparison {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly callBudget: number;
  readonly before: LoopBatchCapacitySide;
  readonly after: LoopBatchCapacitySide;
  /** Exact decimal string for max(0, before.supportedItems - after.supportedItems). */
  readonly lostCapacity: string;
  readonly newlyExceedsBudget: boolean | null;
  readonly callsUnchanged: boolean | null;
  readonly evidenceLevel: 'model_inferred';
}

export interface UnresolvedBatchSizeSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly before: {
    readonly file: string;
    readonly line: number;
    readonly batchSize: number | null;
  };
  readonly after: {
    readonly file: string;
    readonly line: number;
    readonly batchSize: number | null;
  };
}

export interface UnknownMultiplicitySite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly before: {
    readonly file: string;
    readonly line: number;
    readonly multiplicity: QueryBatchMultiplicity;
    readonly batchSize: number | null;
  };
  readonly after: {
    readonly file: string;
    readonly line: number;
    readonly multiplicity: QueryBatchMultiplicity;
    readonly batchSize: number | null;
  };
}

export interface UnmatchedBatchSite {
  readonly side: 'before' | 'after';
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: QueryBatchMultiplicity;
  readonly batchSize: number | null;
}

export type LoopBatchCapacityInconclusiveReason =
  'incomplete-inventory' | 'missing-call-budget' | 'unresolved-batch-size' | 'unknown-multiplicity';

export type LoopBatchCapacityDiagnostic =
  | ({ readonly code: 'batch-capacity-reduced' } & LoopBatchCapacityComparison)
  | { readonly code: 'inconclusive'; readonly reason: LoopBatchCapacityInconclusiveReason };

export interface LoopBatchCapacityResult {
  readonly validatorVersion: typeof LOOP_BATCH_CAPACITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly comparisons: readonly LoopBatchCapacityComparison[];
  readonly unresolvedSizes: readonly UnresolvedBatchSizeSite[];
  readonly unknownMultiplicity: readonly UnknownMultiplicitySite[];
  readonly unmatchedSites: readonly UnmatchedBatchSite[];
  readonly diagnostics: readonly LoopBatchCapacityDiagnostic[];
}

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

function normalizeSnapshot(value: LoopQueryBatchSnapshot): Map<string, LoopQueryBatchSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop batch capacity inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop batch capacity inventory');

  const sites = new Map<string, LoopQueryBatchSite>();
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
      (site.batchSize !== null && (!Number.isSafeInteger(site.batchSize) || site.batchSize < 1))
    )
      throw new Error('invalid loop batch capacity site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop batch capacity site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop batch capacity function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      batchSize: site.batchSize,
    });
  }
  return sites;
}

function callsFor(itemCount: number, batchSize: number): number {
  return Math.floor(itemCount / batchSize) + (itemCount % batchSize === 0 ? 0 : 1);
}

function evaluateSide(
  site: LoopQueryBatchSite,
  batchSize: number,
  callBudget: bigint,
  itemCount: number | null,
): { side: LoopBatchCapacitySide; supported: bigint } {
  const supported = callBudget * BigInt(batchSize);
  if (itemCount === null) {
    return {
      supported,
      side: {
        file: site.file,
        line: site.line,
        batchSize,
        supportedItems: supported.toString(),
        calls: null,
        spareItems: null,
        exceedsBudget: null,
      },
    };
  }
  const items = BigInt(itemCount);
  const exceedsBudget = items > supported;
  const spareItems = exceedsBudget ? 0n : supported - items;
  return {
    supported,
    side: {
      file: site.file,
      line: site.line,
      batchSize,
      supportedItems: supported.toString(),
      calls: callsFor(itemCount, batchSize),
      spareItems: spareItems.toString(),
      exceedsBudget,
    },
  };
}

/**
 * Caller supplies identity stability, inventory completeness, an explicit per-site call budget,
 * and an optional workload item count. Results are arithmetic projections marked model_inferred.
 */
export function compareLoopBatchCapacity(input: LoopBatchCapacityInput): LoopBatchCapacityResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop batch capacity input');
  if (
    input.callBudget !== null &&
    (!Number.isSafeInteger(input.callBudget) || input.callBudget < 0)
  )
    throw new Error('invalid loop batch capacity call budget');
  if (input.itemCount !== null && (!Number.isSafeInteger(input.itemCount) || input.itemCount < 0))
    throw new Error('invalid loop batch capacity item count');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);

  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_BATCH_CAPACITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      comparisons: [],
      unresolvedSizes: [],
      unknownMultiplicity: [],
      unmatchedSites: [],
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };
  }

  if (input.callBudget === null) {
    return {
      validatorVersion: LOOP_BATCH_CAPACITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      comparisons: [],
      unresolvedSizes: [],
      unknownMultiplicity: [],
      unmatchedSites: [],
      diagnostics: [{ code: 'inconclusive', reason: 'missing-call-budget' }],
    };
  }

  const budget = BigInt(input.callBudget);
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const comparisons: LoopBatchCapacityComparison[] = [];
  const unresolvedSizes: UnresolvedBatchSizeSite[] = [];
  const unknownMultiplicity: UnknownMultiplicitySite[] = [];
  const unmatchedSites: UnmatchedBatchSite[] = [];
  const diagnostics: LoopBatchCapacityDiagnostic[] = [];

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);

    if (!previous && current) {
      unmatchedSites.push({
        side: 'after',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        file: current.file,
        line: current.line,
        multiplicity: current.multiplicity,
        batchSize: current.batchSize,
      });
      continue;
    }

    if (previous && !current) {
      unmatchedSites.push({
        side: 'before',
        functionIdentity: previous.functionIdentity,
        siteIdentity: previous.siteIdentity,
        functionName: previous.functionName,
        file: previous.file,
        line: previous.line,
        multiplicity: previous.multiplicity,
        batchSize: previous.batchSize,
      });
      continue;
    }

    if (!previous || !current) continue;

    if (previous.multiplicity === 'unknown' || current.multiplicity === 'unknown') {
      unknownMultiplicity.push({
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: {
          file: previous.file,
          line: previous.line,
          multiplicity: previous.multiplicity,
          batchSize: previous.batchSize,
        },
        after: {
          file: current.file,
          line: current.line,
          multiplicity: current.multiplicity,
          batchSize: current.batchSize,
        },
      });
      continue;
    }

    if (previous.multiplicity !== 'repeated' || current.multiplicity !== 'repeated') {
      continue;
    }

    if (previous.batchSize === null || current.batchSize === null) {
      unresolvedSizes.push({
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: { file: previous.file, line: previous.line, batchSize: previous.batchSize },
        after: { file: current.file, line: current.line, batchSize: current.batchSize },
      });
      continue;
    }

    const beforeEval = evaluateSide(previous, previous.batchSize, budget, input.itemCount);
    const afterEval = evaluateSide(current, current.batchSize, budget, input.itemCount);
    const lost =
      beforeEval.supported > afterEval.supported ? beforeEval.supported - afterEval.supported : 0n;
    const newlyExceedsBudget =
      beforeEval.side.exceedsBudget === null || afterEval.side.exceedsBudget === null
        ? null
        : !beforeEval.side.exceedsBudget && afterEval.side.exceedsBudget;
    const callsUnchanged =
      beforeEval.side.calls === null || afterEval.side.calls === null
        ? null
        : beforeEval.side.calls === afterEval.side.calls;

    const comparison: LoopBatchCapacityComparison = {
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      callBudget: input.callBudget,
      before: beforeEval.side,
      after: afterEval.side,
      lostCapacity: lost.toString(),
      newlyExceedsBudget,
      callsUnchanged,
      evidenceLevel: 'model_inferred',
    };
    comparisons.push(comparison);

    if (lost > 0n) {
      diagnostics.push({
        code: 'batch-capacity-reduced',
        ...comparison,
      });
    }
  }

  if (unresolvedSizes.length > 0) {
    diagnostics.push({ code: 'inconclusive', reason: 'unresolved-batch-size' });
  }
  if (unknownMultiplicity.length > 0) {
    diagnostics.push({ code: 'inconclusive', reason: 'unknown-multiplicity' });
  }

  const status =
    unresolvedSizes.length > 0 || unknownMultiplicity.length > 0 ? 'inconclusive' : 'complete';

  return {
    validatorVersion: LOOP_BATCH_CAPACITY_VERSION,
    status,
    evidenceLevel: 'model_inferred',
    comparisons,
    unresolvedSizes,
    unknownMultiplicity,
    unmatchedSites,
    diagnostics,
  };
}
