/** A narrow comparison of decoded OpenAPI error response declarations. */
export const OPENAPI_ERROR_RESPONSE_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type OperationResponses = {
  path: string;
  method: Method;
  errorCodes: Set<string>;
  errorClasses: Set<'4XX' | '5XX'>;
  hasDefault: boolean;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-error-response-declaration' | 'lost-error-response-documentation';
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

function extractResponses(
  value: unknown,
): { errorCodes: Set<string>; errorClasses: Set<'4XX' | '5XX'>; hasDefault: boolean } | null {
  if (!record(value)) return null;
  const errorCodes = new Set<string>();
  const errorClasses = new Set<'4XX' | '5XX'>();
  let hasDefault = false;
  for (const status of Object.keys(value)) {
    const response = value[status];
    if (!validResponse(response)) return null;
    if (status === 'default') {
      hasDefault = true;
    } else if (/^[1-5]XX$/.test(status)) {
      if (status === '4XX' || status === '5XX') errorClasses.add(status);
    } else if (/^[1-5][0-9]{2}$/.test(status)) {
      if (status.startsWith('4') || status.startsWith('5')) errorCodes.add(status);
    } else {
      return null;
    }
  }
  return { errorCodes, errorClasses, hasDefault };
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
      result.set(JSON.stringify([path, method]), { path, method, ...responses });
    }
  }
  return result;
}

/** Compares explicit 4xx/5xx declarations on retained path and method pairs only. */
export function compareOpenApiErrorResponseLoss(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_ERROR_RESPONSE_LOSS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_ERROR_RESPONSE_LOSS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const status of [...oldOperation.errorCodes].sort()) {
      if (current.errorCodes.has(status)) continue;
      const base = {
        path: oldOperation.path,
        method: oldOperation.method,
        status,
        evidenceLevel: 'static_tool' as const,
      };
      diagnostics.push({ code: 'removed-error-response-declaration', ...base });
      const errorClass = status.startsWith('4') ? '4XX' : '5XX';
      if (!current.hasDefault && !current.errorClasses.has(errorClass))
        diagnostics.push({ code: 'lost-error-response-documentation', ...base });
    }
  }
  return { validatorVersion: OPENAPI_ERROR_RESPONSE_LOSS_VERSION, status: 'complete', diagnostics };
}
