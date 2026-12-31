/** A narrow comparison of retained OpenAPI JSON request dictionary value schemas. */
export const OPENAPI_REQUEST_MAP_VALUES_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Primitive = 'string' | 'number' | 'integer' | 'boolean';
type ValueSchema = {
  type: Primitive;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  enum?: readonly (string | number | boolean)[];
};
type Operation = { path: string; method: Method; value: ValueSchema | null };
type Constraint =
  | { name: 'type'; before: Primitive; after: Primitive }
  | { name: 'minLength' | 'maxLength' | 'minimum' | 'maximum'; value: number }
  | { name: 'enum'; removedValues: readonly (string | number | boolean)[] };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'narrowed-request-map-values';
      path: string;
      method: Method;
      constraints: readonly Constraint[];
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

// Traverse unsupported content too, bounding work and refusing non-JSON graphs.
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

function valueSchema(value: unknown): ValueSchema | undefined {
  if (!record(value)) return undefined;
  const disallowed = ['$ref', '$dynamicRef', 'oneOf', 'anyOf', 'allOf', 'not', 'patternProperties'];
  if (disallowed.some((key) => Object.hasOwn(value, key))) return undefined;
  const allowed = [
    'type',
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'enum',
    'format',
    'description',
    'title',
    'default',
    'examples',
    'deprecated',
    'readOnly',
    'writeOnly',
  ];
  if (!only(value, allowed)) return undefined;
  if (
    typeof value.type !== 'string' ||
    !['string', 'number', 'integer', 'boolean'].includes(value.type)
  )
    return undefined;
  const type = value.type as Primitive;
  const lengths = ['minLength', 'maxLength'] as const;
  for (const key of lengths) {
    const candidate = value[key];
    if (
      candidate !== undefined &&
      (typeof candidate !== 'number' || !Number.isSafeInteger(candidate) || candidate < 0)
    )
      return undefined;
  }
  for (const key of ['minimum', 'maximum'] as const) {
    if (
      value[key] !== undefined &&
      (typeof value[key] !== 'number' || !Number.isFinite(value[key]))
    )
      return undefined;
  }
  if (
    (type !== 'string' && lengths.some((key) => value[key] !== undefined)) ||
    (!['number', 'integer'].includes(type) &&
      ['minimum', 'maximum'].some((key) => value[key] !== undefined))
  )
    return undefined;
  if (
    typeof value.minLength === 'number' &&
    typeof value.maxLength === 'number' &&
    value.minLength > value.maxLength
  )
    return undefined;
  if (
    typeof value.minimum === 'number' &&
    typeof value.maximum === 'number' &&
    value.minimum > value.maximum
  )
    return undefined;
  let enumValues: readonly (string | number | boolean)[] | undefined;
  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || value.enum.length === 0) return undefined;
    const seen = new Set<string>();
    for (const item of value.enum) {
      if (
        (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') ||
        (typeof item === 'number' && !Number.isFinite(item)) ||
        (type === 'string' && typeof item !== 'string') ||
        (['number', 'integer'].includes(type) && typeof item !== 'number') ||
        (type === 'integer' && typeof item === 'number' && !Number.isInteger(item)) ||
        (type === 'boolean' && typeof item !== 'boolean')
      )
        return undefined;
      const key = JSON.stringify(item);
      if (seen.has(key)) return undefined;
      seen.add(key);
    }
    enumValues = [...value.enum].sort((a, b) =>
      compareStrings(JSON.stringify(a), JSON.stringify(b)),
    );
  }
  return {
    type,
    ...(value.minLength === undefined ? {} : { minLength: value.minLength as number }),
    ...(value.maxLength === undefined ? {} : { maxLength: value.maxLength as number }),
    ...(value.minimum === undefined ? {} : { minimum: value.minimum as number }),
    ...(value.maximum === undefined ? {} : { maximum: value.maximum as number }),
    ...(enumValues === undefined ? {} : { enum: enumValues }),
  };
}

function mapValue(value: unknown): ValueSchema | null | undefined {
  if (value === undefined) return null;
  if (!record(value)) return undefined;
  if (
    Object.hasOwn(value, 'patternProperties') ||
    ['$ref', '$dynamicRef', 'oneOf', 'anyOf', 'allOf', 'not'].some((key) =>
      Object.hasOwn(value, key),
    )
  )
    return undefined;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (!record(value.additionalProperties)) return undefined;
    if (!only(value, ['type', 'properties', 'additionalProperties', 'required'])) return undefined;
    if (value.type !== 'object') return undefined;
    if (
      value.properties !== undefined &&
      (!record(value.properties) || Object.keys(value.properties).length > 0)
    )
      return undefined;
    if (
      value.required !== undefined &&
      (!Array.isArray(value.required) || value.required.length !== 0)
    )
      return undefined;
    return valueSchema(value.additionalProperties);
  }
  // A patternProperties-only dictionary is explicitly outside this profile.
  if (Object.hasOwn(value, 'patternProperties')) return undefined;
  return null;
}

function extractRequestBody(value: unknown): ValueSchema | null | undefined {
  if (value === undefined) return null;
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    !record(value.content)
  )
    return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean')
  )
    return undefined;
  const media = value.content['application/json'];
  if (media === undefined) return null;
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  return mapValue(media.schema);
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
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined && typeof operation.operationId !== 'string')
      )
        return null;
      const parsed = extractRequestBody(operation.requestBody);
      if (parsed === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, value: parsed });
    }
  }
  return result;
}

function narrowing(before: ValueSchema, after: ValueSchema): Constraint[] {
  const constraints: Constraint[] = [];
  if (before.type === 'number' && after.type === 'integer') {
    constraints.push({ name: 'type', before: before.type, after: after.type });
  } else if (
    before.type !== after.type &&
    !(before.type === 'integer' && after.type === 'number')
  ) {
    return constraints;
  }
  for (const key of ['minLength', 'minimum'] as const) {
    const next = after[key];
    const previous = before[key];
    if (next !== undefined && (previous === undefined || next > previous))
      constraints.push({ name: key, value: next });
  }
  for (const key of ['maxLength', 'maximum'] as const) {
    const next = after[key];
    const previous = before[key];
    if (next !== undefined && (previous === undefined || next < previous))
      constraints.push({ name: key, value: next });
  }
  if (after.enum !== undefined) {
    const kept = new Set(after.enum.map((item) => JSON.stringify(item)));
    const removedValues =
      before.enum === undefined
        ? []
        : before.enum.filter((item) => !kept.has(JSON.stringify(item)));
    if (before.enum === undefined || removedValues.length > 0)
      constraints.push({ name: 'enum', removedValues });
  }
  return constraints;
}

/** Compares the supported primitive values of retained JSON request dictionaries. */
export function compareOpenApiRequestMapValues(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_MAP_VALUES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_MAP_VALUES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.value || !current.value) continue;
    const constraints = narrowing(oldOperation.value, current.value);
    if (constraints.length)
      diagnostics.push({
        code: 'narrowed-request-map-values',
        path: current.path,
        method: current.method,
        constraints,
        evidenceLevel: 'static_tool',
      });
  }
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return 'path' in b ? -1 : 0;
    if (!('path' in b)) return 1;
    return compareStrings(a.path, b.path) || compareStrings(a.method, b.method);
  });
  return { validatorVersion: OPENAPI_REQUEST_MAP_VALUES_VERSION, status: 'complete', diagnostics };
}
