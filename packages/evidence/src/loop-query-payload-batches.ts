/** Compares caller-normalized payload-bounded batching observations; it does not inspect or execute code. */
export const LOOP_QUERY_PAYLOAD_BATCHES_VERSION = '1.0.0';

export type QueryPayloadBatchMultiplicity = 'unknown' | 'single' | 'repeated';

export interface LoopQueryPayloadBatchSite {
  /** Stable identity supplied by the caller across revisions. */
  readonly functionIdentity: string;
  /** Stable identity of this access site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: QueryPayloadBatchMultiplicity;
  /** Explicit maximum items per request, or null when unresolved. */
  readonly maxItems: number | null;
  /** Explicit maximum encoded payload bytes per request (including overhead), or null when unresolved. */
  readonly maxPayloadBytes: number | null;
  /** Explicit fixed byte overhead per request, or null when unresolved. */
  readonly requestOverheadBytes: number | null;
}

export interface LoopQueryPayloadBatchSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryPayloadBatchSite[];
}

export interface LoopQueryPayloadBatchesInput {
  readonly before: LoopQueryPayloadBatchSnapshot;
  readonly after: LoopQueryPayloadBatchSnapshot;
  /** Ordered list of encoded item byte sizes supplied for both revisions, or null when unknown. */
  readonly itemSizesBytes: readonly number[] | null;
}

export interface PayloadBatchLocation {
  readonly file: string;
  readonly line: number;
  readonly maxItems: number;
  readonly maxPayloadBytes: number;
  readonly requestOverheadBytes: number;
  readonly requests: number;
}

export type LoopQueryPayloadBatchDiagnostic =
  | {
      readonly code: 'payload-batch-requests-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: PayloadBatchLocation;
      readonly after: PayloadBatchLocation;
      readonly additionalRequests: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'item-exceeds-empty-request';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly revision: 'before' | 'after';
      readonly file: string;
      readonly line: number;
      readonly itemIndex: number;
      readonly itemBytes: number;
      readonly requestOverheadBytes: number;
      readonly maxPayloadBytes: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

interface ResolvedPayloadBatchSite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: QueryPayloadBatchMultiplicity;
  readonly maxItems: number;
  readonly maxPayloadBytes: number;
  readonly requestOverheadBytes: number;
}

type PackingResult =
  | { readonly kind: 'ok'; readonly requests: number }
  | { readonly kind: 'item-too-large'; readonly itemIndex: number; readonly itemBytes: number };

const SITE_LIMIT = 10_000;
const ITEM_LIMIT = 100_000;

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

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeItemSizes(value: unknown): readonly number[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new Error('invalid loop query payload batch items');
  if (value.length > ITEM_LIMIT)
    throw new Error('invalid or oversized loop query payload batch items');

  const normalized: number[] = [];
  let totalBytes = 0;
  for (const item of value) {
    if (!isNonNegativeSafeInteger(item))
      throw new Error('invalid loop query payload batch item size');
    if (item > Number.MAX_SAFE_INTEGER - totalBytes)
      throw new Error('unsafe loop query payload batch byte total');
    totalBytes += item;
    normalized.push(item);
  }
  return normalized;
}

function normalizeSnapshot(
  value: LoopQueryPayloadBatchSnapshot,
): Map<string, LoopQueryPayloadBatchSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query payload batch inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query payload batch inventory');

  const sites = new Map<string, LoopQueryPayloadBatchSite>();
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
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      (site.maxItems !== null && !isPositiveSafeInteger(site.maxItems)) ||
      (site.maxPayloadBytes !== null && !isPositiveSafeInteger(site.maxPayloadBytes)) ||
      (site.requestOverheadBytes !== null && !isNonNegativeSafeInteger(site.requestOverheadBytes))
    )
      throw new Error('invalid loop query payload batch site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query payload batch site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query payload batch function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      maxItems: site.maxItems,
      maxPayloadBytes: site.maxPayloadBytes,
      requestOverheadBytes: site.requestOverheadBytes,
    });
  }
  return sites;
}

function isResolvedSite(site: LoopQueryPayloadBatchSite): site is ResolvedPayloadBatchSite {
  return (
    site.maxItems !== null && site.maxPayloadBytes !== null && site.requestOverheadBytes !== null
  );
}

function packGreedy(
  itemSizesBytes: readonly number[],
  maxItems: number,
  maxPayloadBytes: number,
  requestOverheadBytes: number,
): PackingResult {
  if (itemSizesBytes.length === 0) return { kind: 'ok', requests: 0 };

  if (requestOverheadBytes > maxPayloadBytes)
    return { kind: 'item-too-large', itemIndex: 0, itemBytes: itemSizesBytes[0]! };

  const emptyCapacity = maxPayloadBytes - requestOverheadBytes;
  let requests = 0;
  let currentCount = 0;
  let currentBytes = 0;

  for (let index = 0; index < itemSizesBytes.length; index += 1) {
    const itemBytes = itemSizesBytes[index]!;
    if (itemBytes > emptyCapacity) return { kind: 'item-too-large', itemIndex: index, itemBytes };

    if (requests > 0 && currentCount < maxItems && itemBytes <= maxPayloadBytes - currentBytes) {
      currentCount += 1;
      currentBytes += itemBytes;
    } else {
      requests += 1;
      currentCount = 1;
      currentBytes = requestOverheadBytes + itemBytes;
    }
  }

  return { kind: 'ok', requests };
}

/** Caller establishes identity stability, inventory completeness, and ordered encoded item sizes. */
export function compareLoopQueryPayloadBatches(input: LoopQueryPayloadBatchesInput): {
  readonly validatorVersion: typeof LOOP_QUERY_PAYLOAD_BATCHES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryPayloadBatchDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query payload batches input');
  const itemSizesBytes = normalizeItemSizes(input.itemSizesBytes);
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete || itemSizesBytes === null) {
    return {
      validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const diagnostics: LoopQueryPayloadBatchDiagnostic[] = [];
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
    if (!isResolvedSite(previous) || !isResolvedSite(current)) {
      return {
        validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      };
    }

    const beforePacked = packGreedy(
      itemSizesBytes,
      previous.maxItems,
      previous.maxPayloadBytes,
      previous.requestOverheadBytes,
    );
    const afterPacked = packGreedy(
      itemSizesBytes,
      current.maxItems,
      current.maxPayloadBytes,
      current.requestOverheadBytes,
    );

    if (beforePacked.kind === 'item-too-large') {
      diagnostics.push({
        code: 'item-exceeds-empty-request',
        functionIdentity: previous.functionIdentity,
        siteIdentity: previous.siteIdentity,
        functionName: previous.functionName,
        revision: 'before',
        file: previous.file,
        line: previous.line,
        itemIndex: beforePacked.itemIndex,
        itemBytes: beforePacked.itemBytes,
        requestOverheadBytes: previous.requestOverheadBytes,
        maxPayloadBytes: previous.maxPayloadBytes,
        evidenceLevel: 'model_inferred',
      });
    }
    if (afterPacked.kind === 'item-too-large') {
      diagnostics.push({
        code: 'item-exceeds-empty-request',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        revision: 'after',
        file: current.file,
        line: current.line,
        itemIndex: afterPacked.itemIndex,
        itemBytes: afterPacked.itemBytes,
        requestOverheadBytes: current.requestOverheadBytes,
        maxPayloadBytes: current.maxPayloadBytes,
        evidenceLevel: 'model_inferred',
      });
    }
    if (beforePacked.kind !== 'ok' || afterPacked.kind !== 'ok') continue;
    if (afterPacked.requests <= beforePacked.requests) continue;

    diagnostics.push({
      code: 'payload-batch-requests-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: {
        file: previous.file,
        line: previous.line,
        maxItems: previous.maxItems,
        maxPayloadBytes: previous.maxPayloadBytes,
        requestOverheadBytes: previous.requestOverheadBytes,
        requests: beforePacked.requests,
      },
      after: {
        file: current.file,
        line: current.line,
        maxItems: current.maxItems,
        maxPayloadBytes: current.maxPayloadBytes,
        requestOverheadBytes: current.requestOverheadBytes,
        requests: afterPacked.requests,
      },
      additionalRequests: afterPacked.requests - beforePacked.requests,
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
