/** A narrow comparison of numeric constraints on retained OpenAPI 3.1 JSON request properties. */
export const OPENAPI_REQUEST_NUMBER_LIMITS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bound = { value: number; exclusive: boolean };
type NumericProperty = { type: 'number' | 'integer'; minimum?: Bound; maximum?: Bound };
type Operation = { path: string; method: Method; properties: Map<string, NumericProperty> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-request-number-limit' | 'tightened-request-number-limit';
      path: string;
      method: Method;
      property: string;
      limit: 'minimum' | 'maximum';
      value: number;
      exclusive: boolean;
      evidenceLevel: 'static_tool';
    };

function hasSupportedIntegerDomain(property: NumericProperty): boolean {
  if (property.type !== 'integer' || !property.minimum || !property.maximum) return true;
  const { minimum, maximum } = property;
  if (
    !Number.isSafeInteger(Math.ceil(minimum.value)) ||
    !Number.isSafeInteger(Math.floor(maximum.value))
  )
    return false;
  let first = Math.ceil(minimum.value);
  let last = Math.floor(maximum.value);
  if (minimum.exclusive && first === minimum.value) first++;
  if (maximum.exclusive && last === maximum.value) last--;
  return Number.isSafeInteger(first) && Number.isSafeInteger(last) && first <= last;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function boundInput(value: unknown): void {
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

function numericProperty(value: unknown): NumericProperty | undefined | null {
  if (!record(value)) return undefined;
  if (
    ['$ref', '$dynamicRef', 'allOf', 'anyOf', 'oneOf', 'not'].some((key) =>
      Object.hasOwn(value, key),
    )
  )
    return undefined;
  const allowed = [
    'type',
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'title',
    'description',
    'default',
    'examples',
    'deprecated',
    'readOnly',
    'writeOnly',
    'format',
    'multipleOf',
    'minLength',
    'maxLength',
    'pattern',
    'enum',
    'const',
    'nullable',
  ];
  if (!only(value, allowed)) return undefined;
  if (
    (value.minimum !== undefined &&
      (typeof value.minimum !== 'number' || !Number.isFinite(value.minimum))) ||
    (value.maximum !== undefined &&
      (typeof value.maximum !== 'number' || !Number.isFinite(value.maximum))) ||
    (value.exclusiveMinimum !== undefined &&
      (typeof value.exclusiveMinimum !== 'number' || !Number.isFinite(value.exclusiveMinimum))) ||
    (value.exclusiveMaximum !== undefined &&
      (typeof value.exclusiveMaximum !== 'number' || !Number.isFinite(value.exclusiveMaximum)))
  )
    return undefined;
  if (value.type !== 'number' && value.type !== 'integer') return null;
  if (
    (value.minimum !== undefined && value.exclusiveMinimum !== undefined) ||
    (value.maximum !== undefined && value.exclusiveMaximum !== undefined)
  )
    return undefined;
  const result: NumericProperty = { type: value.type };
  if (value.minimum !== undefined || value.exclusiveMinimum !== undefined) {
    const inclusive = value.minimum as number | undefined;
    const exclusive = value.exclusiveMinimum as number | undefined;
    result.minimum =
      inclusive === undefined
        ? { value: exclusive!, exclusive: true }
        : exclusive === undefined || inclusive > exclusive
          ? { value: inclusive, exclusive: false }
          : { value: exclusive, exclusive: true };
  }
  if (value.maximum !== undefined || value.exclusiveMaximum !== undefined) {
    const inclusive = value.maximum as number | undefined;
    const exclusive = value.exclusiveMaximum as number | undefined;
    result.maximum =
      inclusive === undefined
        ? { value: exclusive!, exclusive: true }
        : exclusive === undefined || inclusive < exclusive
          ? { value: inclusive, exclusive: false }
          : { value: exclusive, exclusive: true };
  }
  if (
    result.minimum &&
    result.maximum &&
    (result.minimum.value > result.maximum.value ||
      (result.minimum.value === result.maximum.value &&
        (result.minimum.exclusive || result.maximum.exclusive)))
  )
    return undefined;
  if (!hasSupportedIntegerDomain(result)) return undefined;
  return result;
}

function requestProperties(value: unknown): Map<string, NumericProperty> | null | undefined {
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
    schema.type !== 'object'
  )
    return undefined;
  if (schema.properties !== undefined && !record(schema.properties)) return undefined;
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return undefined;
    const names = new Set<string>();
    for (const name of schema.required) {
      if (typeof name !== 'string' || names.has(name)) return undefined;
      names.add(name);
    }
  }
  const properties = new Map<string, NumericProperty>();
  for (const name of Object.keys(
    (schema.properties as Record<string, unknown> | undefined) ?? {},
  ).sort()) {
    const property = numericProperty((schema.properties as Record<string, unknown>)[name]);
    if (property === undefined) return undefined;
    if (property) properties.set(name, property);
  }
  return properties;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort()) {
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
      const properties = requestProperties(op.requestBody);
      if (properties === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, properties });
    }
  }
  return result;
}

function tighter(
  next: Bound | undefined,
  previous: Bound | undefined,
  limit: 'minimum' | 'maximum',
): boolean {
  if (!next) return false;
  if (!previous) return true;
  if (next.value === previous.value) return next.exclusive && !previous.exclusive;
  return limit === 'minimum' ? next.value > previous.value : next.value < previous.value;
}

/** Complete covers only matching inline numeric properties in retained OpenAPI 3.1 JSON request schemas. */
export function compareOpenApiRequestNumberLimits(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_NUMBER_LIMITS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  boundInput(before);
  boundInput(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_NUMBER_LIMITS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.properties || !current.properties) continue;
    for (const [property, oldSchema] of oldOperation.properties) {
      const newSchema = current.properties.get(property);
      if (!newSchema || oldSchema.type !== newSchema.type) continue;
      for (const limit of ['minimum', 'maximum'] as const) {
        const next = newSchema[limit];
        if (tighter(next, oldSchema[limit], limit))
          diagnostics.push({
            code: oldSchema[limit] ? 'tightened-request-number-limit' : 'new-request-number-limit',
            path: current.path,
            method: current.method,
            property,
            limit,
            value: next!.value,
            exclusive: next!.exclusive,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_NUMBER_LIMITS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
