/** A narrow comparison of required guarantees on retained OpenAPI response headers. */
export const OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Header = { name: string; required: boolean };
type Operation = { path: string; method: Method; responses: Map<string, Map<string, Header>> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'weakened-required-response-header';
      path: string;
      method: Method;
      status: string;
      header: string;
      evidenceLevel: 'static_tool';
    };

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse ignored and unsupported data too, bounding work and refusing non-JSON graphs.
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

function extractHeaders(value: unknown): Map<string, Header> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const result = new Map<string, Header>();
  for (const name of Object.keys(value)) {
    const declaration = value[name];
    if (
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name) ||
      !record(declaration) ||
      !only(declaration, headerAllowedKeys) ||
      (declaration.description !== undefined && typeof declaration.description !== 'string') ||
      (declaration.required !== undefined && typeof declaration.required !== 'boolean') ||
      (declaration.deprecated !== undefined && typeof declaration.deprecated !== 'boolean') ||
      (declaration.allowEmptyValue !== undefined &&
        typeof declaration.allowEmptyValue !== 'boolean') ||
      (declaration.style !== undefined && typeof declaration.style !== 'string') ||
      (declaration.explode !== undefined && typeof declaration.explode !== 'boolean') ||
      (declaration.allowReserved !== undefined && typeof declaration.allowReserved !== 'boolean') ||
      (declaration.schema !== undefined && !record(declaration.schema)) ||
      (declaration.examples !== undefined && !record(declaration.examples)) ||
      (declaration.content !== undefined && !record(declaration.content))
    )
      return null;
    const normalized = name.toLowerCase();
    // A duplicate spelling makes requiredness ambiguous, even when only one says true.
    if (result.has(normalized)) return null;
    result.set(normalized, { name: normalized, required: declaration.required === true });
  }
  return result;
}

function extractResponses(value: unknown): Map<string, Map<string, Header>> | null {
  if (!record(value)) return null;
  const result = new Map<string, Map<string, Header>>();
  for (const status of Object.keys(value)) {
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
    if (status.startsWith('2')) result.set(status, headers);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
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
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      const responses = extractResponses(operation.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

/** A complete result covers only requiredness weakening on retained explicit 2xx headers. */
export function compareOpenApiResponseRequiredHeaders(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const status of [...oldOperation.responses.keys()].sort()) {
      const oldHeaders = oldOperation.responses.get(status)!;
      const currentHeaders = current.responses.get(status);
      if (!currentHeaders) continue;
      for (const name of [...oldHeaders.keys()].sort()) {
        const previous = oldHeaders.get(name)!;
        const next = currentHeaders.get(name);
        // Header removal is owned by compareOpenApiResponseHeaders.
        if (previous.required && next && !next.required)
          diagnostics.push({
            code: 'weakened-required-response-header',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header: name,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
