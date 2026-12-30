/** A narrow comparison of nullable inline primitive OpenAPI 3.0 parameters. */
export const OPENAPI_PARAMETER_NULLABILITY_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type Parameter = { name: string; in: Location; nullable: boolean | null };
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-no-longer-nullable';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      evidenceLevel: 'static_tool';
    };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

function identity(parameter: Pick<Parameter, 'name' | 'in'>): string {
  return JSON.stringify([
    parameter.in,
    parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name,
  ]);
}

function nullable(value: unknown): boolean | null {
  if (!record(value) || !only(value, ['type', 'nullable'])) return null;
  if (
    value.type !== 'string' &&
    value.type !== 'number' &&
    value.type !== 'integer' &&
    value.type !== 'boolean'
  )
    return null;
  if (value.nullable !== undefined && typeof value.nullable !== 'boolean') return null;
  return value.nullable === true;
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const entry of value) {
    if (
      !record(entry) ||
      !only(entry, ['name', 'in', 'required', 'schema']) ||
      typeof entry.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(entry.name) ||
      (entry.in !== 'query' &&
        entry.in !== 'header' &&
        entry.in !== 'path' &&
        entry.in !== 'cookie') ||
      (entry.required !== undefined && typeof entry.required !== 'boolean') ||
      (entry.in === 'path' && entry.required !== true)
    )
      return null;
    const parameter: Parameter = {
      name: entry.name,
      in: entry.in,
      nullable: nullable(entry.schema),
    };
    const key = identity(parameter);
    if (result.has(key)) return null;
    result.set(key, parameter);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.0\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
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
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      const local = parameters(operation.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_PARAMETER_NULLABILITY_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_PARAMETER_NULLABILITY_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares null acceptance for retained inline primitive parameters in OpenAPI 3.0 documents. */
export function compareOpenApiParameterNullability(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PARAMETER_NULLABILITY_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [operationKey, oldOperation] of [...oldOperations].sort(([a], [b]) =>
    compareStrings(a, b),
  )) {
    const current = newOperations.get(operationKey);
    if (!current) continue;
    for (const [parameterKey, oldParameter] of [...oldOperation.parameters].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const newParameter = current.parameters.get(parameterKey);
      if (!newParameter) continue;
      if (oldParameter.nullable === null || newParameter.nullable === null) return inconclusive();
      if (oldParameter.nullable && !newParameter.nullable)
        diagnostics.push({
          code: 'parameter-no-longer-nullable',
          path: current.path,
          method: current.method,
          parameter: { name: newParameter.name, in: newParameter.in },
          evidenceLevel: 'static_tool',
        });
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_NULLABILITY_VERSION,
    status: 'complete',
    diagnostics,
  };
}
