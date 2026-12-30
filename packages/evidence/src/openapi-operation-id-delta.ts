/** A narrow comparison of decoded OpenAPI documents; no parsing or provenance. */
export const OPENAPI_OPERATION_ID_DELTA_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Parameter = { name: string; in: Location; required: boolean };
type Operation = {
  path: string;
  method: Method;
  parameters: Map<string, Parameter>;
  operationId?: string;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-operation-id';
      path: string;
      method: Method;
      operationId: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'changed-operation-id';
      path: string;
      method: Method;
      previousOperationId: string;
      operationId: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'duplicate-operation-id';
      path: string;
      method: Method;
      operationId: string;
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
function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema']) ||
      (p.schema !== undefined && !record(p.schema)) ||
      typeof p.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(p.name) ||
      typeof p.in !== 'string' ||
      !['query', 'header', 'path', 'cookie'].includes(p.in) ||
      (p.required !== undefined && typeof p.required !== 'boolean') ||
      (p.in === 'path' && p.required !== true)
    )
      return null;
    const nameKey = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(nameKey))
      continue;
    const item: Parameter = { name: p.name, in: p.in as Location, required: p.required === true };
    const key = JSON.stringify([item.in, nameKey]);
    if (result.has(key)) return null;
    result.set(key, item);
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
      !only(item, ['parameters', ...methods])
    )
      return null;
    const inherited = parameters(item.parameters);
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const local = parameters(op.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        parameters: effective,
        ...(typeof op.operationId === 'string' ? { operationId: op.operationId } : {}),
      });
    }
  }
  return result;
}

/** A complete result covers only the documented subset, not API compatibility. */
export function compareOpenApiOperationIds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_OPERATION_ID_DELTA_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_OPERATION_ID_DELTA_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  const oldIdCounts = new Map<string, number>();
  const newIdCounts = new Map<string, number>();
  for (const operation of oldOperations.values()) {
    if (operation.operationId !== undefined)
      oldIdCounts.set(operation.operationId, (oldIdCounts.get(operation.operationId) ?? 0) + 1);
  }
  for (const operation of newOperations.values()) {
    if (operation.operationId !== undefined)
      newIdCounts.set(operation.operationId, (newIdCounts.get(operation.operationId) ?? 0) + 1);
  }
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    // Removed HTTP operations belong to compareOpenApiOperations.
    if (!current) continue;
    if (
      oldOperation.operationId !== undefined &&
      oldOperation.operationId !== current.operationId
    ) {
      diagnostics.push(
        current.operationId === undefined
          ? {
              code: 'removed-operation-id',
              path: oldOperation.path,
              method: oldOperation.method,
              operationId: oldOperation.operationId,
              evidenceLevel: 'static_tool',
            }
          : {
              code: 'changed-operation-id',
              path: oldOperation.path,
              method: oldOperation.method,
              previousOperationId: oldOperation.operationId,
              operationId: current.operationId,
              evidenceLevel: 'static_tool',
            },
      );
    }
  }
  for (const operation of newOperations.values()) {
    const id = operation.operationId;
    if (id !== undefined && (newIdCounts.get(id) ?? 0) > 1 && (oldIdCounts.get(id) ?? 0) < 2) {
      diagnostics.push({
        code: 'duplicate-operation-id',
        path: operation.path,
        method: operation.method,
        operationId: id,
        evidenceLevel: 'static_tool',
      });
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    if (a.path < b.path) return -1;
    if (a.path > b.path) return 1;
    const method = methods.indexOf(a.method) - methods.indexOf(b.method);
    if (method) return method;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
  return { validatorVersion: OPENAPI_OPERATION_ID_DELTA_VERSION, status: 'complete', diagnostics };
}
