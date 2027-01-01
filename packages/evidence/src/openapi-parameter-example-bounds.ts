/** Compares retained inline numeric query parameter examples against changed bounds. */
export const OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bounds = {
  type: 'integer' | 'number';
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
};
type Parameter = { name: string; example?: number; schema: Bounds };
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-example-out-of-bounds';
      path: string;
      method: Method;
      parameter: { name: string; in: 'query' };
      keyword: 'minimum' | 'maximum' | 'exclusiveMinimum' | 'exclusiveMaximum';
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

function readSchema(value: unknown): Bounds | null {
  if (
    !record(value) ||
    !only(value, ['type', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'])
  )
    return null;
  if (value.type !== 'integer' && value.type !== 'number') return null;
  const result: Bounds = { type: value.type };
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const) {
    const endpoint = value[key];
    if (endpoint !== undefined) {
      if (typeof endpoint !== 'number' || !Number.isFinite(endpoint)) return null;
      result[key] = endpoint;
    }
  }
  if (
    (result.minimum !== undefined && result.exclusiveMinimum !== undefined) ||
    (result.maximum !== undefined && result.exclusiveMaximum !== undefined) ||
    ((result.minimum ?? result.exclusiveMinimum) !== undefined &&
      (result.maximum ?? result.exclusiveMaximum) !== undefined &&
      (result.minimum ?? result.exclusiveMinimum)! > (result.maximum ?? result.exclusiveMaximum)!)
  )
    return null;
  return result;
}

function readParameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const item of value) {
    if (
      !record(item) ||
      !only(item, ['name', 'in', 'required', 'schema', 'example']) ||
      typeof item.name !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(item.name) ||
      item.in !== 'query' ||
      (item.required !== undefined && typeof item.required !== 'boolean') ||
      (item.example !== undefined &&
        (typeof item.example !== 'number' || !Number.isFinite(item.example)))
    )
      return null;
    const schema = readSchema(item.schema);
    if (
      !schema ||
      (item.example !== undefined && schema.type === 'integer' && !Number.isInteger(item.example))
    )
      return null;
    if (result.has(item.name)) return null;
    result.set(item.name, {
      name: item.name,
      ...(item.example === undefined ? {} : { example: item.example }),
      schema,
    });
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    (value.info !== undefined && !record(value.info)) ||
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
    const inherited = readParameters(item.parameters);
    if (!inherited) return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!record(operation) || !only(operation, ['parameters', 'operationId', 'responses']))
        return null;
      const local = readParameters(operation.parameters);
      if (!local) return null;
      const effective = new Map(inherited);
      for (const [key, parameter] of local) effective.set(key, parameter);
      result.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return result;
}

function violated(
  example: number,
  bounds: Bounds,
): 'minimum' | 'maximum' | 'exclusiveMinimum' | 'exclusiveMaximum' | null {
  const minimum = bounds.minimum;
  if (minimum !== undefined && example < minimum) return 'minimum';
  const exclusiveMinimum = bounds.exclusiveMinimum;
  if (exclusiveMinimum !== undefined && example <= exclusiveMinimum) return 'exclusiveMinimum';
  const maximum = bounds.maximum;
  if (maximum !== undefined && example > maximum) return 'maximum';
  const exclusiveMaximum = bounds.exclusiveMaximum;
  if (exclusiveMaximum !== undefined && example >= exclusiveMaximum) return 'exclusiveMaximum';
  return null;
}

/** A complete result covers retained numeric query parameters with inline numeric examples. */
export function compareOpenApiParameterExampleBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  for (const [key, current] of newOperations) {
    const previous = oldOperations.get(key);
    if (!previous) continue;
    for (const [name, parameter] of current.parameters) {
      const old = previous.parameters.get(name);
      if (
        old?.example !== undefined &&
        old.example === parameter.example &&
        old.schema.type !== parameter.schema.type
      )
        return {
          validatorVersion: OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
    }
  }
  const diagnostics: Diagnostic[] = [];
  for (const [key, current] of newOperations) {
    const previous = oldOperations.get(key);
    if (!previous) continue;
    for (const [name, parameter] of [...current.parameters].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const old = previous.parameters.get(name);
      if (
        !old ||
        old.example === undefined ||
        old.example !== parameter.example ||
        old.schema.type !== parameter.schema.type
      )
        continue;
      const oldViolation = violated(old.example, old.schema);
      const keyword = violated(parameter.example!, parameter.schema);
      if (keyword && !oldViolation) {
        diagnostics.push({
          code: 'parameter-example-out-of-bounds',
          path: current.path,
          method: current.method,
          parameter: { name: parameter.name, in: 'query' },
          keyword,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_EXAMPLE_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
