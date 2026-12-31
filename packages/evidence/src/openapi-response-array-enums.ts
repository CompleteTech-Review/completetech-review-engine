/**
 * A narrow offline comparison of primitive item enum changes inside top-level JSON response arrays.
 * A wider contract never proves that those values are actually returned at runtime.
 */
export const OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION = '1.0.0';
export const OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_ADDED_VALUES = 100;
export const OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_DIAGNOSTICS = 200;

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const compositionKeywords = ['oneOf', 'anyOf', 'allOf', 'not'] as const;
const tupleKeywords = ['prefixItems', 'additionalItems', 'contains', 'unevaluatedItems'] as const;
const primitiveTypes = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const knownNonArrayTypes = ['object', 'string', 'number', 'integer', 'boolean', 'null'] as const;

type Method = (typeof methods)[number];
type PrimitiveType = (typeof primitiveTypes)[number];
type JsonScalar = string | number | boolean | null;
type ScalarEntry = { key: string; value: JsonScalar };

type ItemEnumState =
  { kind: 'non-array' } | { kind: 'open' } | { kind: 'closed'; values: readonly ScalarEntry[] };

type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, ItemEnumState | null>;
};

export type OpenApiResponseArrayEnumDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'expanded-response-array-item-enum';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      location: 'items';
      addedValues: readonly JsonScalar[];
      addedCount: number;
      valuesTruncated?: true;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-response-array-item-enum';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      location: 'items';
      evidenceLevel: 'static_tool';
    };

export type OpenApiResponseArrayEnumResult = {
  validatorVersion: typeof OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiResponseArrayEnumDiagnostic[];
  truncated?: true;
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function scalarRank(value: JsonScalar): number {
  if (value === null) return 0;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 2;
  return 3;
}

function compareScalars(a: JsonScalar, b: JsonScalar): number {
  const rankDiff = scalarRank(a) - scalarRank(b);
  if (rankDiff !== 0) return rankDiff;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  if (typeof a === 'string' && typeof b === 'string') return compareStrings(a, b);
  return 0;
}

function scalarEntry(value: unknown): ScalarEntry | null {
  if (value === null) return { key: 'n', value: null };
  if (typeof value === 'boolean') return { key: value ? 'b:true' : 'b:false', value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const normalized = Object.is(value, -0) ? 0 : value;
    return { key: `d:${String(normalized)}`, value: normalized };
  }
  if (typeof value === 'string') return { key: `s:${JSON.stringify(value)}`, value };
  return null;
}

function matchesDeclaredType(value: JsonScalar, declared: PrimitiveType): boolean {
  if (declared === 'null') return value === null;
  if (declared === 'boolean') return typeof value === 'boolean';
  if (declared === 'string') return typeof value === 'string';
  if (declared === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === 'number' && Number.isInteger(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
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

function hasUnsupportedBranch(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') || compositionKeywords.some((key) => Object.hasOwn(value, key))
  );
}

function extractItemEnum(value: unknown): ItemEnumState | null {
  if (!record(value) || hasUnsupportedBranch(value)) return null;
  if (!only(value, ['type', 'enum'])) return null;

  let declaredType: PrimitiveType | undefined;
  if (Object.hasOwn(value, 'type')) {
    if (
      typeof value.type !== 'string' ||
      !(primitiveTypes as readonly string[]).includes(value.type)
    ) {
      return null;
    }
    declaredType = value.type as PrimitiveType;
  }

  if (!Object.hasOwn(value, 'enum')) return { kind: 'open' };
  if (!Array.isArray(value.enum) || value.enum.length === 0) return null;

  const seen = new Set<string>();
  const entries: ScalarEntry[] = [];
  for (const item of value.enum) {
    const entry = scalarEntry(item);
    if (!entry || seen.has(entry.key)) return null;
    if (declaredType !== undefined && !matchesDeclaredType(entry.value, declaredType)) return null;
    seen.add(entry.key);
    entries.push(entry);
  }
  entries.sort((a, b) => compareScalars(a.value, b.value));
  return { kind: 'closed', values: entries };
}

function extractArraySchema(value: unknown): ItemEnumState | null {
  if (!record(value) || hasUnsupportedBranch(value)) return null;
  if (typeof value.type !== 'string') return null;

  if (value.type !== 'array') {
    return (knownNonArrayTypes as readonly string[]).includes(value.type)
      ? { kind: 'non-array' }
      : null;
  }

  if (tupleKeywords.some((key) => Object.hasOwn(value, key))) return null;
  // Keep item enum location distinct from any enum declared on the array itself.
  if (!only(value, ['type', 'items', 'enum', 'minItems', 'maxItems', 'uniqueItems'])) return null;
  if (value.enum !== undefined && !Array.isArray(value.enum)) return null;
  if (!Object.hasOwn(value, 'items') || !record(value.items)) return null;

  return extractItemEnum(value.items);
}

function extractResponseContent(
  value: unknown,
): { ok: true; state: ItemEnumState | null } | { ok: false } {
  if (value === undefined) return { ok: true, state: null };
  if (!record(value)) return { ok: false };
  const seen = new Set<string>();
  let jsonMedia: Record<string, unknown> | null = null;
  for (const key of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return { ok: false };
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (canonical === 'application/json') jsonMedia = media;
  }
  if (!jsonMedia) return { ok: true, state: null };
  if (jsonMedia.schema === undefined) return { ok: false };
  const state = extractArraySchema(jsonMedia.schema);
  if (!state) return { ok: false };
  return { ok: true, state };
}

function extractResponses(value: unknown): Map<string, ItemEnumState | null> | null {
  if (!record(value)) return null;
  const result = new Map<string, ItemEnumState | null>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    ) {
      return null;
    }
    const content = extractResponseContent(response.content);
    if (!content.ok) return null;
    result.set(status, content.state);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, OperationResponses>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    ) {
      return null;
    }
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'requestBody', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.requestBody !== undefined && !record(op.requestBody)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): OpenApiResponseArrayEnumResult {
  return {
    validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Compares inline primitive item enums inside top-level `application/json` response arrays.
 * Reports member growth and enum removal separately with static_tool evidence ceiling.
 */
export function compareOpenApiResponseArrayEnums(
  before: unknown,
  after: unknown,
): OpenApiResponseArrayEnumResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: OpenApiResponseArrayEnumDiagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldState] of oldOperation.responses) {
      const currentState = currentOperation.responses.get(status);
      if (!oldState || !currentState) continue;
      if (oldState.kind === 'non-array' && currentState.kind === 'non-array') continue;
      if (oldState.kind === 'non-array' || currentState.kind === 'non-array') return inconclusive();
      if (oldState.kind !== 'closed') continue;

      if (currentState.kind === 'open') {
        diagnostics.push({
          code: 'removed-response-array-item-enum',
          path: oldOperation.path,
          method: oldOperation.method,
          status,
          mediaType: 'application/json',
          location: 'items',
          evidenceLevel: 'static_tool',
        });
        continue;
      }

      const existing = new Set(oldState.values.map((entry) => entry.key));
      const addedEntries = currentState.values.filter((entry) => !existing.has(entry.key));
      if (addedEntries.length > 0) {
        const valuesTruncated = addedEntries.length > OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_ADDED_VALUES;
        const addedValues = addedEntries
          .slice(0, OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_ADDED_VALUES)
          .map((entry) => entry.value);
        diagnostics.push({
          code: 'expanded-response-array-item-enum',
          path: oldOperation.path,
          method: oldOperation.method,
          status,
          mediaType: 'application/json',
          location: 'items',
          addedValues,
          addedCount: addedEntries.length,
          ...(valuesTruncated ? { valuesTruncated: true as const } : {}),
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  if (diagnostics.length > OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_DIAGNOSTICS) {
    return {
      validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
      status: 'complete',
      diagnostics: diagnostics.slice(0, OPENAPI_RESPONSE_ARRAY_ENUMS_MAX_DIAGNOSTICS),
      truncated: true,
    };
  }

  return {
    validatorVersion: OPENAPI_RESPONSE_ARRAY_ENUMS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
