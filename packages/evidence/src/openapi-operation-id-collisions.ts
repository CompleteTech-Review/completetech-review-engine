/** Document-wide operationId reuse within supported, decoded OpenAPI paths. */
export const OPENAPI_OPERATION_ID_COLLISIONS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Operation = { path: string; method: (typeof methods)[number] };
type Group = Map<string, Operation>;
type Collision = {
  operationId: string;
  operations: readonly Operation[];
  evidenceLevel: 'static_tool';
} & (
  | { code: 'new-operation-id-collision' }
  | { code: 'operation-id-collision-members-added'; addedOperations: readonly Operation[] }
);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Bound both documents in full, including extensions, before interpreting either one.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function invalid(): never {
    throw new Error('invalid or oversized input');
  }
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) invalid();
    if (typeof v === 'string') {
      if (v.length > 512) invalid();
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v)) invalid();
    active.add(v);
    const keys = Reflect.ownKeys(v);
    if (Array.isArray(v)) {
      if (v.length > 1000 || keys.length !== v.length + 1) invalid();
    } else if (keys.length > 1000) invalid();
    for (const [index, key] of keys.entries()) {
      if (typeof key !== 'string' || key.length > 512) invalid();
      if (Array.isArray(v)) {
        if (key === 'length') continue;
        if (key !== String(index)) invalid();
      }
      const descriptor = Object.getOwnPropertyDescriptor(v, key);
      if (!descriptor?.enumerable || !('value' in descriptor)) invalid();
      visit(descriptor.value, depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => key.startsWith('x-') || allowed.includes(key));
}

// Match the operation delta's inline parameter subset without computing inheritance.
function validParameters(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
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
      return false;
    const name = p.in === 'header' ? p.name.toLowerCase() : p.name;
    if (p.in === 'header' && ['accept', 'content-type', 'authorization'].includes(name)) continue;
    const key = `${p.in}:${name}`;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

function indexIds(value: unknown): Map<string, Group> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;

  // Map insertion order gives each group the same witness order as the operation delta.
  const groups = new Map<string, Group>();
  for (const path of Object.keys(value.paths).sort()) {
    if (path.startsWith('x-')) continue;
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      !validParameters(item.parameters)
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.responses !== undefined && !record(op.responses)) ||
        !validParameters(op.parameters)
      )
        return null;
      if (!Object.hasOwn(op, 'operationId')) continue;
      const id = op.operationId;
      if (typeof id !== 'string' || id.length > 128) return null;
      let group = groups.get(id);
      if (!group) {
        group = new Map();
        groups.set(id, group);
      }
      group.set(`${method} ${path}`, { path, method });
    }
  }
  return groups;
}

export function compareOpenApiOperationIdCollisions(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_OPERATION_ID_COLLISIONS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly (Collision | { code: 'inconclusive' })[];
} {
  bound(before);
  bound(after);
  const previous = indexIds(before);
  const current = indexIds(after);
  const validatorVersion = OPENAPI_OPERATION_ID_COLLISIONS_VERSION;
  if (!previous || !current)
    return { validatorVersion, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

  const diagnostics: Collision[] = [];
  for (const operationId of [...current.keys()].sort()) {
    const group = current.get(operationId);
    if (!group || group.size < 2) continue;
    const old = previous.get(operationId);
    if (!old || old.size < 2) {
      diagnostics.push({
        code: 'new-operation-id-collision',
        operationId,
        operations: [...group.values()],
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    // A new member can replace an old member without increasing the count.
    const addedOperations: Operation[] = [];
    for (const [key, operation] of group) {
      if (!old.has(key)) addedOperations.push(operation);
    }
    if (addedOperations.length > 0)
      diagnostics.push({
        code: 'operation-id-collision-members-added',
        operationId,
        operations: [...group.values()],
        addedOperations,
        evidenceLevel: 'static_tool',
      });
  }
  return { validatorVersion, status: 'complete', diagnostics };
}
