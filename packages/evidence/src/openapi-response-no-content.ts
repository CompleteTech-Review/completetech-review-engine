/** Offline comparison of successful responses that cannot carry HTTP content. */
export const OPENAPI_RESPONSE_NO_CONTENT_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Operation = { path: string; method: Method; conflicts: Map<string, string[]> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-forbidden-response-content';
      path: string;
      method: Method;
      status: string;
      mediaTypes: readonly string[];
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

// Visit ignored fields too. Even a reference must not short-circuit the input bounds.
function boundAndDetectReferences(value: unknown): boolean {
  let count = 0;
  let hasReference = false;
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
    const keys = Reflect.ownKeys(v);
    if (Array.isArray(v)) {
      // A dense JSON array has only its indices followed by the built-in length.
      if (keys.pop() !== 'length' || keys.length !== v.length)
        throw new Error('invalid or oversized input');
    }
    if (keys.length > 1000) throw new Error('invalid or oversized input');
    for (const key of keys) {
      const entry = Object.getOwnPropertyDescriptor(v, key);
      if (typeof key !== 'string' || key.length > 512 || !entry?.enumerable || !('value' in entry))
        throw new Error('invalid or oversized input');
      if (key === '$ref') hasReference = true;
      visit(entry.value, depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
  return hasReference;
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function mediaTypes(content: unknown): string[] | null {
  if (content === undefined) return [];
  if (!record(content)) return null;
  const types = new Set<string>();
  for (const [key, media] of Object.entries(content)) {
    const name = key.toLowerCase();
    if (
      !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key) ||
      types.has(name) ||
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    )
      return null;
    types.add(name);
  }
  return [...types].sort();
}

function conflicts(method: Method, responses: unknown): Map<string, string[]> | null {
  if (!record(responses)) return null;
  const result = new Map<string, string[]>();
  for (const status of Object.keys(responses).sort()) {
    const response = responses[status];
    if (
      !/^[1-5][0-9]{2}$/.test(status) ||
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
    const types = mediaTypes(response.content);
    if (!types) return null;
    const forbidden =
      status === '204' || status === '205' || (method === 'head' && status.startsWith('2'));
    if (forbidden && types.length > 0) result.set(status, types);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    boundAndDetectReferences(value) ||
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
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const found = conflicts(method, op.responses);
      if (!found) return null;
      result.set(JSON.stringify([path, method]), { path, method, conflicts: found });
    }
  }
  return result;
}

/** Report only the first introduction of content per status on a retained operation. */
export function compareOpenApiResponseNoContent(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_NO_CONTENT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  const previous = extract(before);
  const current = extract(after);
  if (!previous || !current)
    return {
      validatorVersion: OPENAPI_RESPONSE_NO_CONTENT_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };

  const diagnostics: Diagnostic[] = [];
  for (const [key, operation] of current) {
    const old = previous.get(key);
    if (!old) continue;
    for (const [status, mediaTypes] of operation.conflicts) {
      if (old.conflicts.has(status)) continue;
      diagnostics.push({
        code: 'new-forbidden-response-content',
        path: operation.path,
        method: operation.method,
        status,
        mediaTypes,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return { validatorVersion: OPENAPI_RESPONSE_NO_CONTENT_VERSION, status: 'complete', diagnostics };
}
