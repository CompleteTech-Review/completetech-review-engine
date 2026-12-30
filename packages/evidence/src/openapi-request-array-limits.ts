/** A bounded comparison of explicit array cardinality on retained OpenAPI JSON body properties. */
export const OPENAPI_REQUEST_ARRAY_LIMITS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Limits = { minItems: number; maxItems?: number };
type Operation = { path: string; method: Method; arrays: ReadonlyMap<string, Limits> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'tightened-min-items' | 'tightened-max-items';
      path: string;
      method: Method;
      property: string;
      beforeLimit?: number;
      afterLimit: number;
      evidenceLevel: 'static_tool';
    };

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse ignored schema payloads too, bounding work and refusing non-JSON graphs.
function bound(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): boolean {
    if (++count > 20000 || depth > 12) return false;
    if (typeof v === 'string') {
      return v.length <= 512;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return true;
    if ((!record(v) && !Array.isArray(v)) || active.has(v)) return false;
    active.add(v);
    const keys = Object.keys(v);
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length)))
      return false;
    for (const key of keys) {
      if (key.length > 512 || !visit((v as Record<string, unknown>)[key], depth + 1)) return false;
    }
    active.delete(v);
    return true;
  }
  return visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function readLimit(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function validateSchema(value: unknown, depth: number): boolean {
  if (depth > 12 || !record(value)) return false;
  const keys = ['type', 'properties', 'required', 'items', 'minItems', 'maxItems'];
  if (!only(value, keys)) return false;
  if (
    value.type !== 'object' &&
    value.type !== 'array' &&
    value.type !== 'string' &&
    value.type !== 'number' &&
    value.type !== 'integer' &&
    value.type !== 'boolean'
  )
    return false;
  const min = readLimit(value.minItems);
  const max = readLimit(value.maxItems);
  if (min === null || max === null || (min !== undefined && max !== undefined && min > max))
    return false;
  if (value.type === 'array') {
    if (value.properties !== undefined || value.required !== undefined) return false;
    if (value.items !== undefined && !validateSchema(value.items, depth + 1)) return false;
  } else if (
    value.items !== undefined ||
    value.minItems !== undefined ||
    value.maxItems !== undefined
  ) {
    return false;
  }
  if (value.type === 'object') {
    if (value.properties !== undefined) {
      if (!record(value.properties)) return false;
      for (const name of Object.keys(value.properties))
        if (!validateSchema(value.properties[name], depth + 1)) return false;
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return false;
      const seen = new Set<string>();
      for (const name of value.required) {
        if (
          typeof name !== 'string' ||
          seen.has(name) ||
          (value.properties !== undefined && !Object.hasOwn(value.properties, name))
        )
          return false;
        seen.add(name);
      }
    }
  } else if (value.properties !== undefined || value.required !== undefined) {
    return false;
  }
  return true;
}

function arrayLimits(value: unknown): Limits | null | undefined {
  if (!validateSchema(value, 0) || !record(value)) return null;
  if (value.type !== 'array') return undefined;
  const min = readLimit(value.minItems) ?? 0;
  const max = readLimit(value.maxItems);
  if (max === null || (max !== undefined && min > max)) return null;
  return { minItems: min, ...(max === undefined ? {} : { maxItems: max }) };
}

function requestArrays(value: unknown): ReadonlyMap<string, Limits> | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  const schema = media.schema;
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties', 'required']) ||
    schema.type !== 'object' ||
    (schema.properties !== undefined && !record(schema.properties))
  )
    return undefined;
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return undefined;
    const seen = new Set<string>();
    for (const name of schema.required) {
      if (
        typeof name !== 'string' ||
        seen.has(name) ||
        (schema.properties !== undefined && !Object.hasOwn(schema.properties, name))
      )
        return undefined;
      seen.add(name);
    }
  }
  const arrays = new Map<string, Limits>();
  for (const name of Object.keys(schema.properties ?? {}).sort(compareStrings)) {
    const limits = arrayLimits(schema.properties![name]);
    if (limits === null) return undefined;
    if (limits !== undefined) arrays.set(name, limits);
  }
  return arrays;
}

function extract(value: unknown): Map<string, Operation> | null {
  const methodsAllowed = ['parameters', ...methods];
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
      !only(item, methodsAllowed) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const arrays = requestArrays(op.requestBody);
      if (arrays === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, arrays });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_ARRAY_LIMITS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_ARRAY_LIMITS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares explicit minItems and maxItems on retained top-level JSON request arrays. */
export function compareOpenApiRequestArrayLimits(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_ARRAY_LIMITS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || oldOperation.arrays === null || current.arrays === null) continue;
    for (const [property, next] of current.arrays) {
      const previous = oldOperation.arrays.get(property);
      if (!previous) continue;
      if (next.minItems > previous.minItems) {
        diagnostics.push({
          code: 'tightened-min-items',
          path: current.path,
          method: current.method,
          property,
          ...(previous.minItems === 0 ? {} : { beforeLimit: previous.minItems }),
          afterLimit: next.minItems,
          evidenceLevel: 'static_tool',
        });
      }
      if (
        next.maxItems !== undefined &&
        (previous.maxItems === undefined || next.maxItems < previous.maxItems)
      ) {
        diagnostics.push({
          code: 'tightened-max-items',
          path: current.path,
          method: current.method,
          property,
          ...(previous.maxItems === undefined ? {} : { beforeLimit: previous.maxItems }),
          afterLimit: next.maxItems,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return (
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.property, b.property) ||
      compareStrings(a.code, b.code)
    );
  });
  return {
    validatorVersion: OPENAPI_REQUEST_ARRAY_LIMITS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
