/** A narrow offline detector for newly colliding OpenAPI request header spellings. */
export const OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const ignoredHeaders = new Set(['accept', 'content-type', 'authorization']);
type Method = (typeof methods)[number];
type Location = 'query' | 'header';
type Origin = 'path' | 'operation';
type Parameter = { name: string; in: Location; origin: Origin };
type CollisionHeader = { name: string; origin: Origin };
type Operation = {
  path: string;
  method: Method;
  collisions: Map<string, readonly CollisionHeader[]>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-request-header-case-collision';
      path: string;
      method: Method;
      normalizedName: string;
      headers: readonly CollisionHeader[];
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

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Exact identity preserves ASCII case so operation overrides only replace identical spellings.
function exactIdentity(parameter: Parameter): string {
  return JSON.stringify([parameter.in, parameter.name]);
}

function asciiLower(value: string): string {
  return value.toLowerCase();
}

function parameters(value: unknown, origin: Origin): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['name', 'in', 'required', 'schema']) ||
      (entry.schema !== undefined && !record(entry.schema)) ||
      typeof entry.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(entry.name) ||
      (entry.in !== 'query' && entry.in !== 'header') ||
      (entry.required !== undefined && typeof entry.required !== 'boolean')
    )
      return null;
    if (entry.in === 'header' && ignoredHeaders.has(asciiLower(entry.name))) continue;
    const parameter: Parameter = { name: entry.name, in: entry.in, origin };
    const key = exactIdentity(parameter);
    if (result.has(key)) return null;
    result.set(key, parameter);
  }
  return result;
}

function headerCollisions(
  effective: Map<string, Parameter>,
): Map<string, readonly CollisionHeader[]> {
  const groups = new Map<string, CollisionHeader[]>();
  for (const parameter of effective.values()) {
    if (parameter.in !== 'header') continue;
    const normalizedName = asciiLower(parameter.name);
    let group = groups.get(normalizedName);
    if (!group) {
      group = [];
      groups.set(normalizedName, group);
    }
    group.push({ name: parameter.name, origin: parameter.origin });
  }
  const collisions = new Map<string, readonly CollisionHeader[]>();
  for (const [normalizedName, headers] of groups) {
    if (headers.length < 2) continue;
    headers.sort((a, b) => compareText(a.name, b.name));
    collisions.set(normalizedName, headers);
  }
  return collisions;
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
  for (const path of Object.keys(value.paths).sort(compareText)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    const inherited = parameters(item.parameters, 'path');
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      const local = parameters(operation.parameters, 'operation');
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        collisions: headerCollisions(effective),
      });
    }
  }
  return result;
}

/** A complete result covers only newly colliding request header spellings in the supported subset. */
export function compareOpenApiRequestHeaderCaseCollisions(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, current] of newOperations) {
    const oldOperation = oldOperations.get(key);
    for (const normalizedName of [...current.collisions.keys()].sort(compareText)) {
      if (oldOperation?.collisions.has(normalizedName)) continue;
      diagnostics.push({
        code: 'new-request-header-case-collision',
        path: current.path,
        method: current.method,
        normalizedName,
        headers: current.collisions.get(normalizedName) ?? [],
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_HEADER_CASE_COLLISION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
