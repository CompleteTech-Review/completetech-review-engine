/** A narrow comparison of inclusive numeric and string length bounds on retained OpenAPI parameters. */
export const OPENAPI_PARAMETER_BOUNDS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
export type OpenApiParameterBoundType = 'integer' | 'number' | 'string';
export type OpenApiParameterBoundKind = 'minimum' | 'maximum' | 'minLength' | 'maxLength';
export type OpenApiParameterBoundChange = 'added' | 'stricter';

type ParameterBounds = {
  type: OpenApiParameterBoundType;
  min: number | null;
  max: number | null;
};

type Parameter = {
  name: string;
  in: Location;
  bounds: ParameterBounds | null;
};

type Operation = {
  path: string;
  method: Method;
  parameters: Map<string, Parameter>;
};

export type OpenApiParameterBoundsDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'narrowed-parameter-bound';
      path: string;
      method: Method;
      parameter: { name: string; in: Location };
      schemaType: OpenApiParameterBoundType;
      bound: OpenApiParameterBoundKind;
      change: OpenApiParameterBoundChange;
      previousBound: number | null;
      nextBound: number;
      evidenceLevel: 'static_tool';
    };

export type OpenApiParameterBoundsResult = {
  validatorVersion: typeof OPENAPI_PARAMETER_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiParameterBoundsDiagnostic[];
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

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function readOptionalFiniteNumber(
  schema: Record<string, unknown>,
  key: 'minimum' | 'maximum',
): number | null | undefined {
  if (!Object.hasOwn(schema, key)) return null;
  const value = schema[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return normalizeZero(value);
}

function readOptionalLengthBound(
  schema: Record<string, unknown>,
  key: 'minLength' | 'maxLength',
): number | null | undefined {
  if (!Object.hasOwn(schema, key)) return null;
  const value = schema[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
  return normalizeZero(value);
}

function extractBounds(value: unknown): ParameterBounds | null {
  if (!record(value)) return null;
  const schemaType = value.type;
  if (schemaType === 'integer' || schemaType === 'number') {
    if (!only(value, ['type', 'minimum', 'maximum'])) return null;
    const min = readOptionalFiniteNumber(value, 'minimum');
    const max = readOptionalFiniteNumber(value, 'maximum');
    if (min === undefined || max === undefined) return null;
    if (min !== null && max !== null && min > max) return null;
    return { type: schemaType, min, max };
  }
  if (schemaType === 'string') {
    if (!only(value, ['type', 'minLength', 'maxLength'])) return null;
    const min = readOptionalLengthBound(value, 'minLength');
    const max = readOptionalLengthBound(value, 'maxLength');
    if (min === undefined || max === undefined) return null;
    if (min !== null && max !== null && min > max) return null;
    return { type: schemaType, min, max };
  }
  return null;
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
    const item: Parameter = {
      name: p.name,
      in: p.in as Location,
      bounds: extractBounds(p.schema),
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

function inconclusive(): OpenApiParameterBoundsResult {
  return {
    validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

function pushBoundNarrowing(
  diagnostics: OpenApiParameterBoundsDiagnostic[],
  operation: Operation,
  parameter: Parameter,
  schemaType: OpenApiParameterBoundType,
  boundKind: OpenApiParameterBoundKind,
  previousBound: number | null,
  nextBound: number | null,
  direction: 'lower' | 'upper',
): void {
  if (nextBound === null) return;
  if (previousBound === null) {
    diagnostics.push({
      code: 'narrowed-parameter-bound',
      path: operation.path,
      method: operation.method,
      parameter: { name: parameter.name, in: parameter.in },
      schemaType,
      bound: boundKind,
      change: 'added',
      previousBound: null,
      nextBound,
      evidenceLevel: 'static_tool',
    });
    return;
  }
  const stricter = direction === 'lower' ? nextBound > previousBound : nextBound < previousBound;
  if (stricter) {
    diagnostics.push({
      code: 'narrowed-parameter-bound',
      path: operation.path,
      method: operation.method,
      parameter: { name: parameter.name, in: parameter.in },
      schemaType,
      bound: boundKind,
      change: 'stricter',
      previousBound,
      nextBound,
      evidenceLevel: 'static_tool',
    });
  }
}

/** A complete result covers only inline inclusive numeric and string length bounds on retained same-type parameters. */
export function compareOpenApiParameterBounds(
  before: unknown,
  after: unknown,
): OpenApiParameterBoundsResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: OpenApiParameterBoundsDiagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    const sortedParameters = [...oldOperation.parameters].sort(([a], [b]) => compareStrings(a, b));
    for (const [paramKey, oldParameter] of sortedParameters) {
      const currentParameter = currentOperation.parameters.get(paramKey);
      if (!currentParameter) continue;
      if (
        !oldParameter.bounds ||
        !currentParameter.bounds ||
        oldParameter.bounds.type !== currentParameter.bounds.type
      )
        return inconclusive();
      const schemaType = currentParameter.bounds.type;
      const lowerKind: OpenApiParameterBoundKind =
        schemaType === 'string' ? 'minLength' : 'minimum';
      const upperKind: OpenApiParameterBoundKind =
        schemaType === 'string' ? 'maxLength' : 'maximum';
      pushBoundNarrowing(
        diagnostics,
        currentOperation,
        currentParameter,
        schemaType,
        lowerKind,
        oldParameter.bounds.min,
        currentParameter.bounds.min,
        'lower',
      );
      pushBoundNarrowing(
        diagnostics,
        currentOperation,
        currentParameter,
        schemaType,
        upperKind,
        oldParameter.bounds.max,
        currentParameter.bounds.max,
        'upper',
      );
    }
  }
  return {
    validatorVersion: OPENAPI_PARAMETER_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
