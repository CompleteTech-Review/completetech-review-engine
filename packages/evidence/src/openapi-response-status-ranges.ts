/** A narrow comparison of effective OpenAPI success response status coverage. */
export const OPENAPI_RESPONSE_STATUS_RANGES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type OperationResponses = { path: string; method: Method; successCodes: Set<number> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-success-response-range';
      path: string;
      method: Method;
      start: string;
      end: string;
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

// Traverse ignored/unsupported data too, bounding work and refusing non-JSON graphs.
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

function validResponse(value: unknown): boolean {
  return (
    record(value) &&
    only(value, ['description', 'content', 'headers', 'links']) &&
    (value.description === undefined || typeof value.description === 'string') &&
    (value.content === undefined || record(value.content)) &&
    (value.headers === undefined || record(value.headers)) &&
    (value.links === undefined || record(value.links))
  );
}

function resolveSuccessCodes(value: unknown): Set<number> | null {
  if (!record(value)) return null;
  const explicit = new Set<number>();
  const classes = new Set<string>();
  let hasDefault = false;
  for (const status of Object.keys(value)) {
    if (!validResponse(value[status])) return null;
    if (status === 'default') {
      hasDefault = true;
    } else if (/^[1-5]XX$/.test(status)) {
      classes.add(status);
    } else if (/^[1-5][0-9]{2}$/.test(status)) {
      explicit.add(Number(status));
    } else {
      return null;
    }
  }
  const successCodes = new Set<number>();
  for (let status = 200; status <= 299; status++) {
    if (explicit.has(status) || classes.has('2XX') || hasDefault) successCodes.add(status);
  }
  return successCodes;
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
      const successCodes = resolveSuccessCodes(op.responses);
      if (!successCodes) return null;
      result.set(JSON.stringify([path, method]), { path, method, successCodes });
    }
  }
  return result;
}

/** Compares effective 2xx response coverage on retained path and method pairs only. */
export function compareOpenApiSuccessResponseStatusRanges(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_STATUS_RANGES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_STATUS_RANGES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    const lost = [...oldOperation.successCodes]
      .filter((status) => !current.successCodes.has(status))
      .sort((left, right) => left - right);
    for (let index = 0; index < lost.length;) {
      const first = lost[index]!;
      let last: number = first;
      index++;
      while (index < lost.length) {
        const next = lost[index];
        if (next === undefined || next !== last + 1) break;
        last = next;
        index++;
      }
      diagnostics.push({
        code: 'lost-success-response-range',
        path: oldOperation.path,
        method: oldOperation.method,
        start: String(first),
        end: String(last),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_STATUS_RANGES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
