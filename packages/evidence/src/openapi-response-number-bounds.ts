/** A narrow comparison of explicit numeric bounds on top-level JSON response properties. */
export const OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bound = { value: number; exclusive: boolean };
type Range = { minimum?: Bound; maximum?: Bound };
type Property = Range | 'other' | null;
type Properties = Map<string, Property>;
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, Properties | null | undefined>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'relaxed-response-number-bound';
      path: string;
      method: Method;
      status: string;
      property: string;
      bound: 'minimum' | 'maximum';
      before: Bound;
      after: Bound;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-response-number-bound';
      path: string;
      method: Method;
      status: string;
      property: string;
      bound: 'minimum' | 'maximum';
      before: Bound;
      evidenceLevel: 'static_tool';
    };

function hasSupportedIntegerDomain(type: unknown, minimum?: Bound, maximum?: Bound): boolean {
  if (type !== 'integer' || !minimum || !maximum) return true;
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

function numeric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function extractRange(value: unknown, openapi: string): Property {
  if (!record(value)) return null;
  if (value.$ref !== undefined) return null;
  if (value.type !== 'number' && value.type !== 'integer') {
    return Object.keys(value).some((key) =>
      [
        'minimum',
        'maximum',
        'exclusiveMinimum',
        'exclusiveMaximum',
        'allOf',
        'anyOf',
        'oneOf',
        'not',
        'if',
        'then',
        'else',
        'dependentSchemas',
      ].includes(key),
    )
      ? null
      : 'other';
  }
  if (!only(value, ['type', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']))
    return null;
  if (
    openapi.startsWith('3.0.') &&
    (Object.hasOwn(value, 'exclusiveMinimum') || Object.hasOwn(value, 'exclusiveMaximum'))
  )
    return null;
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']) {
    if (Object.hasOwn(value, key) && !numeric(value[key])) return null;
  }

  let minimum: Bound | undefined;
  if (numeric(value.minimum)) minimum = { value: value.minimum, exclusive: false };
  if (
    numeric(value.exclusiveMinimum) &&
    (!minimum || value.exclusiveMinimum > minimum.value || value.exclusiveMinimum === minimum.value)
  ) {
    minimum = { value: value.exclusiveMinimum, exclusive: true };
  }
  let maximum: Bound | undefined;
  if (numeric(value.maximum)) maximum = { value: value.maximum, exclusive: false };
  if (
    numeric(value.exclusiveMaximum) &&
    (!maximum || value.exclusiveMaximum < maximum.value || value.exclusiveMaximum === maximum.value)
  ) {
    maximum = { value: value.exclusiveMaximum, exclusive: true };
  }
  if (
    minimum &&
    maximum &&
    (minimum.value > maximum.value ||
      (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive)))
  )
    return null;
  if (!hasSupportedIntegerDomain(value.type, minimum, maximum)) return null;
  return { ...(minimum ? { minimum } : {}), ...(maximum ? { maximum } : {}) };
}

function extractProperties(schema: unknown, openapi: string): Properties | null {
  if (!record(schema) || !only(schema, ['type', 'properties', 'required', 'additionalProperties']))
    return null;
  if (schema.type !== 'object' || !record(schema.properties)) return null;
  const result: Properties = new Map();
  for (const name of Object.keys(schema.properties).sort(compareStrings)) {
    result.set(name, extractRange(schema.properties[name], openapi));
  }
  return result;
}

function extractContent(value: unknown, openapi: string): Properties | null | undefined {
  if (value === undefined) return undefined;
  if (!record(value)) return null;
  let jsonSchema: unknown;
  let foundJson = false;
  const seen = new Set<string>();
  for (const mediaType of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
    const canonical = mediaType.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = value[mediaType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (canonical === 'application/json') {
      foundJson = true;
      jsonSchema = media.schema;
    }
  }
  return foundJson ? extractProperties(jsonSchema, openapi) : undefined;
}

function extractResponses(
  value: unknown,
  openapi: string,
): Map<string, Properties | null | undefined> | null {
  if (!record(value)) return null;
  const result = new Map<string, Properties | null | undefined>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    const content = extractContent(response.content, openapi);
    result.set(status, status.startsWith('2') ? content : undefined);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationResponses>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!record(operation) || !only(operation, ['parameters', 'operationId', 'responses']))
        return null;
      const responses = extractResponses(operation.responses, value.openapi);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

function isRelaxed(bound: 'minimum' | 'maximum', before: Bound, after: Bound): boolean {
  if (bound === 'minimum')
    return (
      after.value < before.value ||
      (after.value === before.value && before.exclusive && !after.exclusive)
    );
  return (
    after.value > before.value ||
    (after.value === before.value && before.exclusive && !after.exclusive)
  );
}

/** Compares explicit numeric ranges on retained JSON properties in retained 2xx responses. */
export function compareOpenApiResponseNumberBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  boundInput(before);
  boundInput(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    for (const [status, oldProperties] of oldOperation.responses) {
      const currentProperties = currentOperation.responses.get(status);
      if (oldProperties === undefined || currentProperties === undefined) continue;
      if (oldProperties === null || currentProperties === null) return inconclusive();
      for (const [property, oldRange] of oldProperties) {
        if (!currentProperties.has(property)) continue;
        const currentRange = currentProperties.get(property);
        if (oldRange === null || currentRange === null || currentRange === undefined)
          return inconclusive();
        if (oldRange === 'other' && currentRange === 'other') continue;
        if (oldRange === 'other' || currentRange === 'other') return inconclusive();
        for (const bound of ['minimum', 'maximum'] as const) {
          const oldBound = oldRange[bound];
          const currentBound = currentRange[bound];
          if (!oldBound) continue;
          if (!currentBound) {
            diagnostics.push({
              code: 'removed-response-number-bound',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              property,
              bound,
              before: oldBound,
              evidenceLevel: 'static_tool',
            });
          } else if (isRelaxed(bound, oldBound, currentBound)) {
            diagnostics.push({
              code: 'relaxed-response-number-bound',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              property,
              bound,
              before: oldBound,
              after: currentBound,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_NUMBER_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
