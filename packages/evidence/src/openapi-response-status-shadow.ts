/**
 * An offline, bounded comparison of effective OpenAPI success response contracts
 * across exact status, 2XX range, and default precedence.
 */
export const OPENAPI_RESPONSE_STATUS_SHADOW_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

export type OpenApiResponseStatusShadowMethod = (typeof methods)[number];

export type OpenApiResponseStatusShadowDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'shadowed-response-media-type';
      path: string;
      method: OpenApiResponseStatusShadowMethod;
      firstStatus: string;
      lastStatus: string;
      beforeResponseKey: string;
      afterResponseKey: string;
      mediaType: string;
      evidenceLevel: 'static_tool';
    };

export type OpenApiResponseStatusShadowResult = {
  validatorVersion: typeof OPENAPI_RESPONSE_STATUS_SHADOW_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiResponseStatusShadowDiagnostic[];
};

type OperationResponses = {
  path: string;
  method: OpenApiResponseStatusShadowMethod;
  exactSuccess: Map<string, Set<string>>;
  range2xx: Set<string> | null;
  defaultResponse: Set<string> | null;
};

type ResolvedSuccessResponse = {
  key: string;
  specificity: 0 | 1 | 2;
  mediaTypes: ReadonlySet<string>;
};

type CoalescedWitness = {
  firstStatus: string;
  lastStatus: string;
  lastCodeNum: number;
  beforeResponseKey: string;
  afterResponseKey: string;
  mediaType: string;
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse ignored/uninterpreted data too, bounding work and refusing non-JSON graphs.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length)))
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > 512) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function extractMediaTypes(value: unknown): Set<string> | null {
  if (value === undefined) return new Set();
  if (!record(value)) return null;
  const result = new Set<string>();
  for (const key of Object.keys(value)) {
    // Accept bare concrete type/subtype tokens only (no wildcards or parameters).
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const canonical = key.toLowerCase();
    if (result.has(canonical)) return null;
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    )
      return null;
    result.add(canonical);
  }
  return result;
}

function extractResponses(value: unknown): Omit<OperationResponses, 'path' | 'method'> | null {
  if (!record(value)) return null;
  const keys = Object.keys(value);
  if (keys.length === 0) return null;
  const exactSuccess = new Map<string, Set<string>>();
  let range2xx: Set<string> | null = null;
  let defaultResponse: Set<string> | null = null;
  for (const status of keys) {
    const isDefault = status === 'default';
    const isRange = /^[1-5]XX$/.test(status);
    const isExact = /^[1-5][0-9]{2}$/.test(status);
    if (!isDefault && !isRange && !isExact) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
    const mediaTypes = extractMediaTypes(response.content);
    if (!mediaTypes) return null;
    if (isDefault) {
      defaultResponse = mediaTypes;
    } else if (status === '2XX') {
      range2xx = mediaTypes;
    } else if (isExact && status.startsWith('2')) {
      exactSuccess.set(status, mediaTypes);
    }
  }
  return { exactSuccess, range2xx, defaultResponse };
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationResponses>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, ...responses });
    }
  }
  return result;
}

function resolveSuccessResponse(
  operation: OperationResponses,
  status: string,
): ResolvedSuccessResponse | null {
  const exact = operation.exactSuccess.get(status);
  if (exact) return { key: status, specificity: 2, mediaTypes: exact };
  if (operation.range2xx) return { key: '2XX', specificity: 1, mediaTypes: operation.range2xx };
  if (operation.defaultResponse)
    return { key: 'default', specificity: 0, mediaTypes: operation.defaultResponse };
  return null;
}

/**
 * Compares effective 2xx response media types across revisions using exact status,
 * 2XX range, and default precedence. Reports media types previously offered for
 * concrete 2xx codes that are lost through a newly selected higher-precedence entry,
 * coalescing equivalent adjacent witnesses without crossing unaffected codes.
 */
export function compareOpenApiResponseStatusShadow(
  before: unknown,
  after: unknown,
): OpenApiResponseStatusShadowResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) {
    return {
      validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: OpenApiResponseStatusShadowDiagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    const coalesced: CoalescedWitness[] = [];
    const active = new Map<string, CoalescedWitness>();

    for (let codeNum = 200; codeNum <= 299; codeNum += 1) {
      const status = String(codeNum);
      const beforeMatch = resolveSuccessResponse(oldOperation, status);
      const afterMatch = resolveSuccessResponse(currentOperation, status);
      if (!beforeMatch || !afterMatch) continue;
      if (afterMatch.specificity <= beforeMatch.specificity) continue;

      for (const mediaType of [...beforeMatch.mediaTypes].sort(compareStrings)) {
        if (afterMatch.mediaTypes.has(mediaType)) continue;
        const witnessKey = JSON.stringify([beforeMatch.key, afterMatch.key, mediaType]);
        const previous = active.get(witnessKey);
        if (previous && previous.lastCodeNum + 1 === codeNum) {
          previous.lastCodeNum = codeNum;
          previous.lastStatus = status;
        } else {
          const entry: CoalescedWitness = {
            firstStatus: status,
            lastStatus: status,
            lastCodeNum: codeNum,
            beforeResponseKey: beforeMatch.key,
            afterResponseKey: afterMatch.key,
            mediaType,
          };
          coalesced.push(entry);
          active.set(witnessKey, entry);
        }
      }
    }

    coalesced.sort(
      (a, b) =>
        compareStrings(a.firstStatus, b.firstStatus) ||
        compareStrings(a.lastStatus, b.lastStatus) ||
        compareStrings(a.beforeResponseKey, b.beforeResponseKey) ||
        compareStrings(a.afterResponseKey, b.afterResponseKey) ||
        compareStrings(a.mediaType, b.mediaType),
    );

    for (const witness of coalesced) {
      diagnostics.push({
        code: 'shadowed-response-media-type',
        path: oldOperation.path,
        method: oldOperation.method,
        firstStatus: witness.firstStatus,
        lastStatus: witness.lastStatus,
        beforeResponseKey: witness.beforeResponseKey,
        afterResponseKey: witness.afterResponseKey,
        mediaType: witness.mediaType,
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: OPENAPI_RESPONSE_STATUS_SHADOW_VERSION,
    status: 'complete',
    diagnostics,
  };
}
