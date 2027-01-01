/** A narrow comparison of widened inline integer bounds on explicit OpenAPI 2xx response headers. */
export const OPENAPI_RESPONSE_HEADER_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bounds = { minimum: number | null; maximum: number | null };
type OperationHeaders = {
  path: string;
  method: Method;
  responses: Map<string, Map<string, Bounds>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'widened-response-header-bound';
      path: string;
      method: Method;
      status: string;
      header: string;
      side: 'minimum' | 'maximum';
      previous: number;
      current: number | null;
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

function integerBounds(value: unknown): Bounds | null {
  if (!record(value)) return null;
  if (
    Object.hasOwn(value, '$ref') ||
    ['allOf', 'anyOf', 'oneOf', 'not'].some((key) => Object.hasOwn(value, key))
  )
    return null;
  if (value.type !== 'integer') {
    // Other inline types do not describe an integer range and are outside this comparison.
    return null;
  }
  if (!only(value, ['type', 'minimum', 'maximum'])) return null;
  for (const key of ['minimum', 'maximum'] as const) {
    if (
      Object.hasOwn(value, key) &&
      (typeof value[key] !== 'number' || !Number.isSafeInteger(value[key]))
    )
      return null;
  }
  const minimum = Object.hasOwn(value, 'minimum') ? (value.minimum as number) : null;
  const maximum = Object.hasOwn(value, 'maximum') ? (value.maximum as number) : null;
  if (minimum !== null && maximum !== null && minimum > maximum) return null;
  return { minimum, maximum };
}

function extractHeaderBounds(value: unknown): Map<string, Bounds> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const result = new Map<string, Bounds>();
  const seen = new Set<string>();
  for (const name of Object.keys(value).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase()),
  )) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    const header = value[name];
    if (
      !record(header) ||
      !only(header, headerAllowedKeys) ||
      (header.description !== undefined && typeof header.description !== 'string') ||
      (header.required !== undefined && typeof header.required !== 'boolean') ||
      (header.deprecated !== undefined && typeof header.deprecated !== 'boolean') ||
      (header.allowEmptyValue !== undefined && typeof header.allowEmptyValue !== 'boolean') ||
      (header.style !== undefined && typeof header.style !== 'string') ||
      (header.explode !== undefined && typeof header.explode !== 'boolean') ||
      (header.allowReserved !== undefined && typeof header.allowReserved !== 'boolean') ||
      (header.schema !== undefined && !record(header.schema)) ||
      (header.examples !== undefined && !record(header.examples)) ||
      (header.content !== undefined && !record(header.content))
    )
      return null;
    const key = name.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    if (header.schema === undefined) continue;
    const schema = header.schema;
    if (
      Object.hasOwn(schema, '$ref') ||
      ['allOf', 'anyOf', 'oneOf', 'not'].some((part) => Object.hasOwn(schema, part))
    )
      return null;
    if (schema.type !== 'integer') continue;
    const bounds = integerBounds(schema);
    if (!bounds) return null;
    result.set(key, bounds);
  }
  return result;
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
          (typeof op.operationId !== 'string' || op.operationId.length > 128)) ||
        !record(op.responses)
      )
        return null;
      const responses = new Map<string, Map<string, Bounds>>();
      for (const status of Object.keys(op.responses).sort()) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'content', 'headers', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.content !== undefined && !record(response.content)) ||
          (response.links !== undefined && !record(response.links))
        )
          return null;
        const headers = extractHeaderBounds(response.headers);
        if (!headers) return null;
        if (status.startsWith('2')) responses.set(status, headers);
      }
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

/** Compares only inline integer range widening for retained response headers. */
export function compareOpenApiResponseHeaderBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_HEADER_BOUNDS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldHeaders] of oldOperation.responses) {
      const newHeaders = current.responses.get(status);
      if (!newHeaders) continue;
      for (const [header, oldBounds] of oldHeaders) {
        const newBounds = newHeaders.get(header);
        if (!newBounds) continue;
        if (
          oldBounds.minimum !== null &&
          (newBounds.minimum === null || newBounds.minimum < oldBounds.minimum)
        ) {
          diagnostics.push({
            code: 'widened-response-header-bound',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header,
            side: 'minimum',
            previous: oldBounds.minimum,
            current: newBounds.minimum,
            evidenceLevel: 'static_tool',
          });
        }
        if (
          oldBounds.maximum !== null &&
          (newBounds.maximum === null || newBounds.maximum > oldBounds.maximum)
        ) {
          diagnostics.push({
            code: 'widened-response-header-bound',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header,
            side: 'maximum',
            previous: oldBounds.maximum,
            current: newBounds.maximum,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
