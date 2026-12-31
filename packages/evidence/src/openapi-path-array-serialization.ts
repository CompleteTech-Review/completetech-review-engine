/** A narrow comparison of effective serialization for retained inline OpenAPI path arrays. */
export const OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type PathArrayStyle = 'simple' | 'label' | 'matrix';
type EffectiveSerialization = { style: PathArrayStyle; explode: boolean };
type Parameter = {
  name: string;
  in: Location;
  serialization: EffectiveSerialization | null;
};
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-path-array-serialization';
      path: string;
      method: Method;
      parameter: { name: string; in: 'path' };
      before: EffectiveSerialization;
      after: EffectiveSerialization;
      evidenceLevel: 'static_tool';
    };

const primitiveItemTypes = new Set(['string', 'number', 'integer', 'boolean']);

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

function isInlinePrimitiveArraySchema(value: unknown): boolean {
  if (!record(value) || !only(value, ['type', 'items'])) return false;
  if (value.type !== 'array' || !record(value.items) || !only(value.items, ['type'])) return false;
  return typeof value.items.type === 'string' && primitiveItemTypes.has(value.items.type);
}

function resolveSerialization(param: Record<string, unknown>): EffectiveSerialization | null {
  if (param.in !== 'path' || !isInlinePrimitiveArraySchema(param.schema)) return null;
  const rawStyle = param.style === undefined ? 'simple' : param.style;
  if (rawStyle !== 'simple' && rawStyle !== 'label' && rawStyle !== 'matrix') return null;
  if (param.explode !== undefined && typeof param.explode !== 'boolean') return null;
  const explode = param.explode ?? false;
  return { style: rawStyle, explode };
}

function hasEquivalentArrayEncoding(
  before: EffectiveSerialization,
  after: EffectiveSerialization,
): boolean {
  if (before.style !== after.style) return false;
  // In OpenAPI, explode does not alter simple-style array encoding.
  if (before.style === 'simple') return true;
  return before.explode === after.explode;
}

function parameters(value: unknown): Map<string, Parameter> | null {
  if (value === undefined) return new Map();
  if (!Array.isArray(value)) return null;
  const result = new Map<string, Parameter>();
  for (const p of value) {
    if (
      !record(p) ||
      !only(p, ['name', 'in', 'required', 'schema', 'style', 'explode']) ||
      (p.schema !== undefined && !record(p.schema)) ||
      (p.style !== undefined && typeof p.style !== 'string') ||
      (p.explode !== undefined && typeof p.explode !== 'boolean') ||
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
    const item: Parameter = {
      name: p.name,
      in: p.in as Location,
      serialization: resolveSerialization(p),
    };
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
      result.set(JSON.stringify([path, method]), { path, method, parameters: effective });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only effective style/explode encoding changes on retained inline path arrays. */
export function compareOpenApiPathArraySerialization(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    const sortedParameters = [...oldOperation.parameters].sort(([a], [b]) => compareStrings(a, b));
    for (const [paramKey, oldParameter] of sortedParameters) {
      const currentParameter = currentOperation.parameters.get(paramKey);
      if (!currentParameter) continue;
      if (
        oldParameter.in !== 'path' ||
        currentParameter.in !== 'path' ||
        !oldParameter.serialization ||
        !currentParameter.serialization
      ) {
        return inconclusive();
      }
      if (!hasEquivalentArrayEncoding(oldParameter.serialization, currentParameter.serialization)) {
        diagnostics.push({
          code: 'changed-path-array-serialization',
          path: currentOperation.path,
          method: currentOperation.method,
          parameter: { name: currentParameter.name, in: 'path' },
          before: { ...oldParameter.serialization },
          after: { ...currentParameter.serialization },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_PATH_ARRAY_SERIALIZATION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
