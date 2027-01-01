/** Quantifies caller-normalized repeated full-set sorting across paged loop reads; it does not inspect code, infer query plans, or execute queries. */
export const LOOP_QUERY_REPEATED_SORT_PAGES_VERSION = '1.0.0';

export type LoopQuerySortPageMultiplicity = 'unknown' | 'single' | 'repeated';

export type LoopQuerySortExecutionStrategy =
  | 'sort-full-candidate-set-per-page'
  | 'single-materialization-reused'
  | 'independent-ordering'
  | 'unknown';

export interface LoopQueryRepeatedSortPageSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this query site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQuerySortPageMultiplicity;
  /** Stable caller-supplied identity for the ordering and candidate set; never inferred from SQL. */
  readonly orderingIdentity: string;
  /** Caller-established sort execution model across paged loop iterations. */
  readonly executionStrategy: LoopQuerySortExecutionStrategy;
  /** Full candidate set row count submitted to sorting, or null when unresolved. */
  readonly candidateRows: number | null;
  /** Declared number of paged read iterations executed in the loop, or null when unresolved. */
  readonly pageCount: number | null;
  /** Optional declared maximum rows requested per page, or null when variable/unresolved. */
  readonly pageSize?: number | null;
  /** Declared total rows returned across all pages, or null when unresolved. */
  readonly returnedRows: number | null;
}

export interface LoopQueryRepeatedSortPagesSnapshot {
  /** False when control flow or site inventory is incomplete. */
  readonly complete: boolean;
  readonly sites: readonly LoopQueryRepeatedSortPageSite[];
}

export interface LoopQueryRepeatedSortPagesInput {
  readonly before: LoopQueryRepeatedSortPagesSnapshot;
  readonly after: LoopQueryRepeatedSortPagesSnapshot;
}

export interface RepeatedSortPageLocation {
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQuerySortPageMultiplicity;
  readonly executionStrategy: 'sort-full-candidate-set-per-page' | 'single-materialization-reused';
  readonly candidateRows: number;
  readonly pageCount: number;
  readonly pageSize: number | null;
  readonly returnedRows: number;
  readonly hasPartialFinalPage: boolean | null;
  readonly candidateRowsSubmittedToSort: number;
  readonly singleMaterializationSortRows: number;
  readonly redundantSortRows: number;
}

export type LoopQueryRepeatedSortPagesInconclusiveReason =
  | 'incomplete-snapshot'
  | 'unknown-multiplicity'
  | 'unknown-execution-strategy'
  | 'incomparable-independent-ordering'
  | 'missing-count'
  | 'returned-rows-changed'
  | 'arithmetic-overflow';

export type LoopQueryRepeatedSortPagesDiagnostic =
  | {
      readonly code: 'repeated-sort-work-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly orderingIdentity: string;
      readonly returnedRows: number;
      readonly before: RepeatedSortPageLocation;
      readonly after: RepeatedSortPageLocation;
      readonly additionalSortRows: number;
      readonly additionalRedundantSortRows: number;
      readonly evidenceLevel: 'model_inferred';
      readonly patternBasis: 'inferred_request_pattern';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-snapshot';
      readonly evidenceLevel: 'model_inferred';
      readonly patternBasis: 'inferred_request_pattern';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: Exclude<LoopQueryRepeatedSortPagesInconclusiveReason, 'incomplete-snapshot'>;
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly orderingIdentity: string;
      readonly beforeFile: string;
      readonly beforeLine: number;
      readonly afterFile: string;
      readonly afterLine: number;
      readonly evidenceLevel: 'model_inferred';
      readonly patternBasis: 'inferred_request_pattern';
    };

export interface LoopQueryRepeatedSortPagesResult {
  readonly validatorVersion: typeof LOOP_QUERY_REPEATED_SORT_PAGES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly patternBasis: 'inferred_request_pattern';
  readonly diagnostics: readonly LoopQueryRepeatedSortPagesDiagnostic[];
}

interface NormalizedSortPageSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: LoopQuerySortPageMultiplicity;
  readonly orderingIdentity: string;
  readonly executionStrategy: LoopQuerySortExecutionStrategy;
  readonly candidateRows: number | null;
  readonly pageCount: number | null;
  readonly pageSize: number | null;
  readonly returnedRows: number | null;
}

interface SortWorkEstimate {
  readonly candidateRowsSubmittedToSort: number;
  readonly singleMaterializationSortRows: number;
  readonly redundantSortRows: number;
}

const SITE_LIMIT = 10_000;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MULTIPLICITIES: readonly LoopQuerySortPageMultiplicity[] = ['unknown', 'single', 'repeated'];
const EXECUTION_STRATEGIES: readonly LoopQuerySortExecutionStrategy[] = [
  'sort-full-candidate-set-per-page',
  'single-materialization-reused',
  'independent-ordering',
  'unknown',
];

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

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function checkedMultiply(left: number, right: number): number | null {
  if (left === 0 || right === 0) return 0;
  const product = BigInt(left) * BigInt(right);
  if (product > MAX_SAFE_BIGINT) return null;
  return Number(product);
}

function computePartialFinalPage(
  pageCount: number,
  pageSize: number | null,
  returnedRows: number,
): boolean | null {
  if (pageSize === null) return null;
  if (pageCount === 0) return false;
  return BigInt(returnedRows) < BigInt(pageCount) * BigInt(pageSize);
}

function computeSortWork(
  strategy: 'sort-full-candidate-set-per-page' | 'single-materialization-reused',
  candidateRows: number,
  pageCount: number,
): SortWorkEstimate | null {
  if (pageCount === 0 || candidateRows === 0) {
    return {
      candidateRowsSubmittedToSort: 0,
      singleMaterializationSortRows: 0,
      redundantSortRows: 0,
    };
  }

  if (strategy === 'single-materialization-reused') {
    return {
      candidateRowsSubmittedToSort: candidateRows,
      singleMaterializationSortRows: candidateRows,
      redundantSortRows: 0,
    };
  }

  const submitted = checkedMultiply(pageCount, candidateRows);
  if (submitted === null) return null;
  return {
    candidateRowsSubmittedToSort: submitted,
    singleMaterializationSortRows: candidateRows,
    redundantSortRows: submitted - candidateRows,
  };
}

function normalizeSnapshot(
  value: LoopQueryRepeatedSortPagesSnapshot,
): Map<string, NormalizedSortPageSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query repeated sort pages inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query repeated sort pages inventory');

  const sites = new Map<string, NormalizedSortPageSite>();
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
      !isPositiveSafeInteger(site.line) ||
      !MULTIPLICITIES.includes(site.multiplicity) ||
      !validText(site.orderingIdentity, 512) ||
      !EXECUTION_STRATEGIES.includes(site.executionStrategy) ||
      (site.candidateRows !== null && !isNonNegativeSafeInteger(site.candidateRows)) ||
      (site.pageCount !== null && !isNonNegativeSafeInteger(site.pageCount)) ||
      (site.pageSize !== undefined &&
        site.pageSize !== null &&
        !isPositiveSafeInteger(site.pageSize)) ||
      (site.returnedRows !== null && !isNonNegativeSafeInteger(site.returnedRows))
    )
      throw new Error('invalid loop query repeated sort page site');

    const pageSize = site.pageSize ?? null;
    if (site.multiplicity === 'single' && site.pageCount !== null && site.pageCount > 1)
      throw new Error('single-multiplicity site cannot declare multiple pages');
    if (site.pageCount === 0 && site.returnedRows !== null && site.returnedRows > 0)
      throw new Error('returned rows must be zero when page count is zero');
    if (
      site.pageCount !== null &&
      pageSize !== null &&
      site.returnedRows !== null &&
      BigInt(site.returnedRows) > BigInt(site.pageCount) * BigInt(pageSize)
    )
      throw new Error('returned rows exceed declared page capacity');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query repeated sort page site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query repeated sort page function identity');
    functionNames.set(site.functionIdentity, site.functionName);

    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      orderingIdentity: site.orderingIdentity,
      executionStrategy: site.executionStrategy,
      candidateRows: site.candidateRows,
      pageCount: site.pageCount,
      pageSize,
      returnedRows: site.returnedRows,
    });
  }
  return sites;
}

function siteInconclusive(
  reason: Exclude<LoopQueryRepeatedSortPagesInconclusiveReason, 'incomplete-snapshot'>,
  previous: NormalizedSortPageSite,
  current: NormalizedSortPageSite,
): LoopQueryRepeatedSortPagesDiagnostic {
  return {
    code: 'inconclusive',
    reason,
    functionIdentity: current.functionIdentity,
    siteIdentity: current.siteIdentity,
    functionName: current.functionName,
    orderingIdentity: current.orderingIdentity,
    beforeFile: previous.file,
    beforeLine: previous.line,
    afterFile: current.file,
    afterLine: current.line,
    evidenceLevel: 'model_inferred',
    patternBasis: 'inferred_request_pattern',
  };
}

/**
 * Compares caller-confirmed per-page full-candidate-set sorting against reused single
 * materialization across retained query sites. Results are analytical estimates marked
 * model_inferred and make no claim about database execution plans or runtime latency.
 */
export function compareLoopQueryRepeatedSortPages(
  input: LoopQueryRepeatedSortPagesInput,
): LoopQueryRepeatedSortPagesResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query repeated sort pages input');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_REPEATED_SORT_PAGES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-snapshot',
          evidenceLevel: 'model_inferred',
          patternBasis: 'inferred_request_pattern',
        },
      ],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const diagnostics: LoopQueryRepeatedSortPagesDiagnostic[] = [];
  let hasInconclusiveSite = false;

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (!previous || !current) continue;
    if (previous.orderingIdentity !== current.orderingIdentity) continue;

    if (
      (previous.multiplicity === 'single' && current.multiplicity === 'single') ||
      (previous.multiplicity === 'repeated' && current.multiplicity === 'single')
    )
      continue;

    if (previous.multiplicity === 'unknown' || current.multiplicity === 'unknown') {
      hasInconclusiveSite = true;
      diagnostics.push(siteInconclusive('unknown-multiplicity', previous, current));
      continue;
    }

    if (current.executionStrategy === 'independent-ordering') continue;

    if (previous.executionStrategy === 'unknown' || current.executionStrategy === 'unknown') {
      hasInconclusiveSite = true;
      diagnostics.push(siteInconclusive('unknown-execution-strategy', previous, current));
      continue;
    }

    if (previous.executionStrategy === 'independent-ordering') {
      if (current.executionStrategy === 'single-materialization-reused') continue;
      hasInconclusiveSite = true;
      diagnostics.push(siteInconclusive('incomparable-independent-ordering', previous, current));
      continue;
    }

    if (
      previous.candidateRows === null ||
      current.candidateRows === null ||
      previous.pageCount === null ||
      current.pageCount === null ||
      previous.returnedRows === null ||
      current.returnedRows === null
    ) {
      hasInconclusiveSite = true;
      diagnostics.push(siteInconclusive('missing-count', previous, current));
      continue;
    }

    if (previous.returnedRows !== current.returnedRows) {
      hasInconclusiveSite = true;
      diagnostics.push(siteInconclusive('returned-rows-changed', previous, current));
      continue;
    }

    const beforeWork = computeSortWork(
      previous.executionStrategy,
      previous.candidateRows,
      previous.pageCount,
    );
    const afterWork = computeSortWork(
      current.executionStrategy,
      current.candidateRows,
      current.pageCount,
    );
    if (beforeWork === null || afterWork === null) {
      hasInconclusiveSite = true;
      diagnostics.push(siteInconclusive('arithmetic-overflow', previous, current));
      continue;
    }

    if (
      afterWork.candidateRowsSubmittedToSort <= beforeWork.candidateRowsSubmittedToSort ||
      afterWork.redundantSortRows <= beforeWork.redundantSortRows
    )
      continue;

    diagnostics.push({
      code: 'repeated-sort-work-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      orderingIdentity: current.orderingIdentity,
      returnedRows: current.returnedRows,
      before: {
        file: previous.file,
        line: previous.line,
        multiplicity: previous.multiplicity,
        executionStrategy: previous.executionStrategy,
        candidateRows: previous.candidateRows,
        pageCount: previous.pageCount,
        pageSize: previous.pageSize,
        returnedRows: previous.returnedRows,
        hasPartialFinalPage: computePartialFinalPage(
          previous.pageCount,
          previous.pageSize,
          previous.returnedRows,
        ),
        ...beforeWork,
      },
      after: {
        file: current.file,
        line: current.line,
        multiplicity: current.multiplicity,
        executionStrategy: current.executionStrategy,
        candidateRows: current.candidateRows,
        pageCount: current.pageCount,
        pageSize: current.pageSize,
        returnedRows: current.returnedRows,
        hasPartialFinalPage: computePartialFinalPage(
          current.pageCount,
          current.pageSize,
          current.returnedRows,
        ),
        ...afterWork,
      },
      additionalSortRows:
        afterWork.candidateRowsSubmittedToSort - beforeWork.candidateRowsSubmittedToSort,
      additionalRedundantSortRows: afterWork.redundantSortRows - beforeWork.redundantSortRows,
      evidenceLevel: 'model_inferred',
      patternBasis: 'inferred_request_pattern',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_REPEATED_SORT_PAGES_VERSION,
    status: hasInconclusiveSite ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    patternBasis: 'inferred_request_pattern',
    diagnostics,
  };
}
