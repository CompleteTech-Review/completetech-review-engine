/** A narrow comparison of declared primitive schema types on surviving 2xx OpenAPI response headers. */
export const RESPONSE_HEADER_SCHEMA_CHANGE_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitives = ['string', 'integer', 'number', 'boolean'] as const;
type Method = (typeof methods)[number];
type Primitive = (typeof primitives)[number];
type OperationHeaders = {
  path: string;
  method: Method;
  successHeaders: Map<string, Map<string, Primitive>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-response-header-schema-type';
      path: string;
      method: Method;
      status: string;
      header: string;
      beforeType: Primitive;
      afterType: Primitive;
      evidenceLevel: 'static_tool';
    };

const headerAllowedKeys = [
  'description',
  'required',
  'deprecated',
  'allowEmptyValue',
  'style',
  'explode',
  'allowReserved',
  'schema',
  'example',
  'examples',
  'content',
] as const;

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

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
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

function isValidHeaderObject(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    only(value, headerAllowedKeys) &&
    (value.description === undefined || typeof value.description === 'string') &&
    (value.required === undefined || typeof value.required === 'boolean') &&
    (value.deprecated === undefined || typeof value.deprecated === 'boolean') &&
    (value.allowEmptyValue === undefined || typeof value.allowEmptyValue === 'boolean') &&
    (value.style === undefined || typeof value.style === 'string') &&
    (value.explode === undefined || typeof value.explode === 'boolean') &&
    (value.allowReserved === undefined || typeof value.allowReserved === 'boolean') &&
    (value.schema === undefined || record(value.schema)) &&
    (value.examples === undefined || record(value.examples)) &&
    (value.content === undefined || record(value.content))
  );
}

function primitiveType(value: unknown): Primitive | null {
  if (
    !record(value) ||
    '$ref' in value ||
    'allOf' in value ||
    'oneOf' in value ||
    'anyOf' in value ||
    'not' in value
  )
    return null;
  if (typeof value.type !== 'string' || !primitives.includes(value.type as Primitive)) return null;
  return value.type as Primitive;
}

function extractHeaders(
  value: unknown,
  requirePrimitiveSchema: boolean,
): Map<string, Primitive> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const normalized = new Map<string, Primitive>();
  const seen = new Set<string>();
  for (const name of Object.keys(value)) {
    // Reject $ref, whitespace, empty names and non-token header names.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    const headerObject = value[name];
    if (!isValidHeaderObject(headerObject)) return null;
    const key = name.toLowerCase();
    // Ambiguous case variants on the same response are inconclusive.
    if (seen.has(key)) return null;
    seen.add(key);
    if (requirePrimitiveSchema) {
      const type = primitiveType(headerObject.schema);
      if (!type) return null;
      normalized.set(key, type);
    }
  }
  return normalized;
}

function extractSuccessHeaders(value: unknown): Map<string, Map<string, Primitive>> | null {
  if (!record(value)) return null;
  const successHeaders = new Map<string, Map<string, Primitive>>();
  for (const status of Object.keys(value)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.content !== undefined && !record(response.content)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
    const isSuccess = status.startsWith('2');
    const headers = extractHeaders(response.headers, isSuccess);
    if (!headers) return null;
    if (isSuccess) successHeaders.set(status, headers);
  }
  return successHeaders;
}

function extract(value: unknown): Map<string, OperationHeaders> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationHeaders>();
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
      const successHeaders = extractSuccessHeaders(op.responses);
      if (!successHeaders) return null;
      result.set(JSON.stringify([path, method]), { path, method, successHeaders });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof RESPONSE_HEADER_SCHEMA_CHANGE_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only declared primitive schema type changes on surviving 2xx response headers. */
export function compareResponseHeaderSchemaTypes(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof RESPONSE_HEADER_SCHEMA_CHANGE_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  const sortedOldOperations = [...oldOperations.values()].sort(
    (a, b) => compareStrings(a.path, b.path) || compareStrings(a.method, b.method),
  );
  for (const oldOperation of sortedOldOperations) {
    const current = newOperations.get(JSON.stringify([oldOperation.path, oldOperation.method]));
    // Removed operations are reported by compareOpenApiOperations, not duplicated here.
    if (!current) continue;
    for (const status of [...oldOperation.successHeaders.keys()].sort(compareStrings)) {
      const currentHeaders = current.successHeaders.get(status);
      // Removed response codes are reported by compareOpenApiSuccessResponses.
      if (!currentHeaders) continue;
      const oldHeaders = oldOperation.successHeaders.get(status)!;
      for (const header of [...oldHeaders.keys()].sort(compareStrings)) {
        const afterType = currentHeaders.get(header);
        // Removed headers are reported by compareOpenApiResponseHeaders, not duplicated here.
        if (!afterType) continue;
        const beforeType = oldHeaders.get(header)!;
        if (beforeType !== afterType)
          diagnostics.push({
            code: 'changed-response-header-schema-type',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header,
            beforeType,
            afterType,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: RESPONSE_HEADER_SCHEMA_CHANGE_VERSION,
    status: 'complete',
    diagnostics,
  };
}
