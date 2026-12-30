/** A narrow comparison of additionalProperties closing in retained OpenAPI JSON request bodies. */
export const OPENAPI_CLOSED_REQUESTS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Operation = { path: string; method: Method; closed: boolean | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'request-object-closed';
      path: string;
      method: Method;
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

function requestClosed(value: unknown): boolean | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (
    !record(media) ||
    !only(media, ['schema', 'example', 'examples', 'encoding']) ||
    !Object.hasOwn(media, 'schema') ||
    (media.examples !== undefined && !record(media.examples)) ||
    (media.encoding !== undefined && !record(media.encoding))
  )
    return undefined;
  const schema = media.schema;
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties', 'required', 'additionalProperties']) ||
    schema.type !== 'object'
  )
    return undefined;
  if (schema.properties !== undefined && !record(schema.properties)) return undefined;
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return undefined;
    const names = new Set<string>();
    for (const name of schema.required) {
      if (typeof name !== 'string' || names.has(name)) return undefined;
      names.add(name);
    }
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
    return undefined;
  return schema.additionalProperties === false;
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const closed = requestClosed(op.requestBody);
      if (closed === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, closed });
    }
  }
  return result;
}

/** Complete covers only retained inline application/json object request schemas. */
export function compareOpenApiClosedRequests(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_CLOSED_REQUESTS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || oldOperation.closed === null || current.closed === null) continue;
    if (!oldOperation.closed && current.closed)
      diagnostics.push({
        code: 'request-object-closed',
        path: current.path,
        method: current.method,
        evidenceLevel: 'static_tool',
      });
  }
  return { validatorVersion: OPENAPI_CLOSED_REQUESTS_VERSION, status: 'complete', diagnostics };
}
