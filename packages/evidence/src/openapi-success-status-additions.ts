/** A narrow comparison of explicit OpenAPI success status additions; no parsing or provenance. */
export const OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type OperationResponses = { path: string; method: Method; responses: Map<string, true> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'added-success-response';
      path: string;
      method: Method;
      status: string;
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

function extractResponses(value: unknown): Map<string, true> | null {
  if (!record(value)) return null;
  const statuses = new Map<string, true>();
  for (const status of Object.keys(value)) {
    if (!/^(?:[1-5][0-9]{2}|[1-5]XX|default)$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.content !== undefined && !record(response.content)) ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
    statuses.set(status, true);
  }
  return statuses;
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
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function previouslyCovered(responses: Map<string, true>, status: string): boolean {
  return responses.has('default') || responses.has(`${status[0]}XX`);
}

/** A complete result covers explicit 2xx additions on retained operations in the bounded subset. */
export function compareOpenApiSuccessStatusAdditions(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };

  const diagnostics: Diagnostic[] = [];
  for (const [key, current] of newOperations) {
    const previous = oldOperations.get(key);
    if (!previous) continue;
    for (const status of [...current.responses.keys()]
      .filter((code) => /^2[0-9]{2}$/.test(code))
      .sort()) {
      if (previous.responses.has(status) || previouslyCovered(previous.responses, status)) continue;
      diagnostics.push({
        code: 'added-success-response',
        path: current.path,
        method: current.method,
        status,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_SUCCESS_STATUS_ADDITIONS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
