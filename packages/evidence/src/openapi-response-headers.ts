/** A narrow comparison of explicit OpenAPI 2xx response headers; no parsing or provenance. */
export const OPENAPI_RESPONSE_HEADERS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type OperationHeaders = { path: string; method: Method; successHeaders: Map<string, Set<string>> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-response-header';
      path: string;
      method: Method;
      status: string;
      header: string;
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

function isValidHeaderObject(value: unknown): boolean {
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

function extractHeaders(value: unknown): Set<string> | null {
  if (value === undefined) return new Set();
  if (!record(value)) return null;
  const normalized = new Set<string>();
  for (const name of Object.keys(value)) {
    // Reject $ref, whitespace, empty names and non-token header names.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    if (!isValidHeaderObject(value[name])) return null;
    const key = name.toLowerCase();
    // Ambiguous case variants on the same response are inconclusive.
    if (normalized.has(key)) return null;
    normalized.add(key);
  }
  return normalized;
}

function extractSuccessHeaders(value: unknown): Map<string, Set<string>> | null {
  if (!record(value)) return null;
  const successHeaders = new Map<string, Set<string>>();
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
    const headers = extractHeaders(response.headers);
    if (!headers) return null;
    if (status.startsWith('2')) successHeaders.set(status, headers);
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
  for (const path of Object.keys(value.paths).sort()) {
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

/** A complete result covers only declared header removals on retained 2xx responses. */
export function compareOpenApiResponseHeaders(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADERS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    // Removed operations are reported by compareOpenApiOperations, not duplicated here.
    if (!current) continue;
    for (const status of [...oldOperation.successHeaders.keys()].sort()) {
      const currentHeaders = current.successHeaders.get(status);
      // Removed response codes are reported by compareOpenApiSuccessResponses.
      if (!currentHeaders) continue;
      const oldHeaders = oldOperation.successHeaders.get(status)!;
      for (const header of [...oldHeaders].sort()) {
        if (!currentHeaders.has(header))
          diagnostics.push({
            code: 'removed-response-header',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADERS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
