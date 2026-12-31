/** A narrow comparison of required OpenAPI parameter moves between request locations. */
export const OPENAPI_PARAMETER_LOCATION_MOVES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Location = 'query' | 'header' | 'path' | 'cookie';
type MoveLocation = 'query' | 'header' | 'cookie';
type ScalarType = 'string' | 'number' | 'integer' | 'boolean';
type Parameter = {
  name: string;
  in: Location;
  required: boolean;
  type: ScalarType | null;
};
type Operation = { path: string; method: Method; parameters: Map<string, Parameter> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'parameter-location-moved';
      path: string;
      method: Method;
      parameter: { name: string; from: MoveLocation; to: MoveLocation };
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

function isMoveLocation(location: Location): location is MoveLocation {
  return location === 'query' || location === 'header' || location === 'cookie';
}

function identity(parameter: Pick<Parameter, 'name' | 'in'>): string {
  return JSON.stringify([
    parameter.in,
    parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name,
  ]);
}

function namesMatch(a: Pick<Parameter, 'name' | 'in'>, b: Pick<Parameter, 'name' | 'in'>): boolean {
  if (a.in === 'header' || b.in === 'header') {
    return a.name.toLowerCase() === b.name.toLowerCase();
  }
  return a.name === b.name;
}

function extractScalarType(value: unknown): ScalarType | null {
  if (!record(value) || !only(value, ['type'])) return null;
  return value.type === 'string' ||
    value.type === 'number' ||
    value.type === 'integer' ||
    value.type === 'boolean'
    ? value.type
    : null;
}

function parameters(value: unknown): Map<string, Parameter> | null {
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
      (entry.in !== 'query' &&
        entry.in !== 'header' &&
        entry.in !== 'path' &&
        entry.in !== 'cookie') ||
      (entry.required !== undefined && typeof entry.required !== 'boolean') ||
      (entry.in === 'path' && entry.required !== true)
    )
      return null;
    if (
      entry.in === 'header' &&
      ['accept', 'content-type', 'authorization'].includes(entry.name.toLowerCase())
    )
      continue;
    const parameter: Parameter = {
      name: entry.name,
      in: entry.in,
      required: entry.required === true,
      type: extractScalarType(entry.schema),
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
  validatorVersion: typeof OPENAPI_PARAMETER_LOCATION_MOVES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Compares decoded OpenAPI documents and reports former required query, header,
 * or cookie parameters replaced by a required parameter of the same unambiguous
 * name and scalar shape in a different location on a retained operation.
 */
export function compareOpenApiParameterLocationMoves(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_PARAMETER_LOCATION_MOVES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const newOperation = newOperations.get(opKey);
    if (!newOperation) continue;

    const oldEntries = [...oldOperation.parameters].sort(([a], [b]) => compareStrings(a, b));
    const newEntries = [...newOperation.parameters].sort(([a], [b]) => compareStrings(a, b));

    for (const [, param] of oldEntries) {
      if (param.type === null) return inconclusive();
    }
    for (const [, param] of newEntries) {
      if (param.type === null) return inconclusive();
    }

    const oldParams = oldEntries.map(([, p]) => p);
    const newParams = newEntries.map(([, p]) => p);

    for (const [oldKey, oldParam] of oldEntries) {
      if (!oldParam.required || !isMoveLocation(oldParam.in)) continue;
      if (newOperation.parameters.has(oldKey)) continue;

      const addedMatches = newEntries.filter(
        ([newKey, newParam]) =>
          !oldOperation.parameters.has(newKey) &&
          newParam.in !== oldParam.in &&
          isMoveLocation(newParam.in) &&
          namesMatch(oldParam, newParam),
      );
      if (addedMatches.length !== 1) continue;

      const newParam = addedMatches[0]![1];
      if (!newParam.required || !isMoveLocation(newParam.in)) continue;
      if (oldParam.type !== newParam.type) continue;

      const oldNameMatches = oldParams.filter((p) => namesMatch(oldParam, p));
      const newNameMatches = newParams.filter((p) => namesMatch(oldParam, p));
      const reverseOldMatches = oldParams.filter((p) => namesMatch(newParam, p));
      const reverseNewMatches = newParams.filter((p) => namesMatch(newParam, p));
      if (
        oldNameMatches.length !== 1 ||
        newNameMatches.length !== 1 ||
        reverseOldMatches.length !== 1 ||
        reverseNewMatches.length !== 1
      )
        continue;

      diagnostics.push({
        code: 'parameter-location-moved',
        path: newOperation.path,
        method: newOperation.method,
        parameter: { name: newParam.name, from: oldParam.in, to: newParam.in },
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: OPENAPI_PARAMETER_LOCATION_MOVES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
