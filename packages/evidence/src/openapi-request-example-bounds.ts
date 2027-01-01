/** A narrow offline check of retained inline JSON request examples against direct numeric bounds. */
export const OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Dialect = '3.0' | '3.1';
type BoundKeyword = 'minimum' | 'maximum' | 'exclusiveMinimum' | 'exclusiveMaximum';
type Bound = { value: number; exclusive: boolean; keyword: BoundKeyword };
type NumericProperty = { type: 'number' | 'integer'; minimum?: Bound; maximum?: Bound };
type MediaEntry = {
  properties: Map<string, NumericProperty>;
  examples: Map<string, Record<string, unknown>>;
};
type OperationRequest = {
  path: string;
  method: Method;
  media: MediaEntry | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-request-example-bound';
      path: string;
      method: Method;
      mediaType: 'application/json';
      exampleName: string;
      property: string;
      keyword: BoundKeyword;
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

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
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

function hasCompositionOrRef(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, '$dynamicRef') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'not')
  );
}

function hasSupportedIntegerDomain(property: NumericProperty): boolean {
  if (property.type !== 'integer' || !property.minimum || !property.maximum) return true;
  const { minimum, maximum } = property;
  let first = Math.ceil(minimum.value);
  let last = Math.floor(maximum.value);
  const adjustsFirst = minimum.exclusive && first === minimum.value;
  const adjustsLast = maximum.exclusive && last === maximum.value;
  if (adjustsFirst) first++;
  if (adjustsLast) last--;
  return (
    (!adjustsFirst || Number.isSafeInteger(first)) &&
    (!adjustsLast || Number.isSafeInteger(last)) &&
    first <= last
  );
}

function extractNumericProperty(
  value: unknown,
  dialect: Dialect,
): NumericProperty | null | undefined {
  if (!record(value) || hasCompositionOrRef(value)) return undefined;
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
    'enum',
    'const',
    'nullable',
  ];
  if (!only(value, allowed)) return undefined;
  if (value.type !== 'number' && value.type !== 'integer') return null;

  const result: NumericProperty = { type: value.type };

  if (dialect === '3.0') {
    if (
      (value.minimum !== undefined &&
        (typeof value.minimum !== 'number' || !Number.isFinite(value.minimum))) ||
      (value.maximum !== undefined &&
        (typeof value.maximum !== 'number' || !Number.isFinite(value.maximum))) ||
      (value.exclusiveMinimum !== undefined && typeof value.exclusiveMinimum !== 'boolean') ||
      (value.exclusiveMaximum !== undefined && typeof value.exclusiveMaximum !== 'boolean')
    ) {
      return undefined;
    }
    if (
      (value.exclusiveMinimum !== undefined && value.minimum === undefined) ||
      (value.exclusiveMaximum !== undefined && value.maximum === undefined)
    ) {
      return undefined;
    }
    if (value.minimum !== undefined) {
      const exclusive = value.exclusiveMinimum === true;
      result.minimum = {
        value: value.minimum,
        exclusive,
        keyword: exclusive ? 'exclusiveMinimum' : 'minimum',
      };
    }
    if (value.maximum !== undefined) {
      const exclusive = value.exclusiveMaximum === true;
      result.maximum = {
        value: value.maximum,
        exclusive,
        keyword: exclusive ? 'exclusiveMaximum' : 'maximum',
      };
    }
  } else {
    if (
      (value.minimum !== undefined &&
        (typeof value.minimum !== 'number' || !Number.isFinite(value.minimum))) ||
      (value.maximum !== undefined &&
        (typeof value.maximum !== 'number' || !Number.isFinite(value.maximum))) ||
      (value.exclusiveMinimum !== undefined &&
        (typeof value.exclusiveMinimum !== 'number' || !Number.isFinite(value.exclusiveMinimum))) ||
      (value.exclusiveMaximum !== undefined &&
        (typeof value.exclusiveMaximum !== 'number' || !Number.isFinite(value.exclusiveMaximum)))
    ) {
      return undefined;
    }
    if (
      (value.minimum !== undefined && value.exclusiveMinimum !== undefined) ||
      (value.maximum !== undefined && value.exclusiveMaximum !== undefined)
    ) {
      return undefined;
    }
    if (value.minimum !== undefined) {
      result.minimum = { value: value.minimum, exclusive: false, keyword: 'minimum' };
    } else if (value.exclusiveMinimum !== undefined) {
      result.minimum = {
        value: value.exclusiveMinimum,
        exclusive: true,
        keyword: 'exclusiveMinimum',
      };
    }
    if (value.maximum !== undefined) {
      result.maximum = { value: value.maximum, exclusive: false, keyword: 'maximum' };
    } else if (value.exclusiveMaximum !== undefined) {
      result.maximum = {
        value: value.exclusiveMaximum,
        exclusive: true,
        keyword: 'exclusiveMaximum',
      };
    }
  }

  if (
    result.minimum &&
    result.maximum &&
    (result.minimum.value > result.maximum.value ||
      (result.minimum.value === result.maximum.value &&
        (result.minimum.exclusive || result.maximum.exclusive)))
  ) {
    return undefined;
  }
  if (!hasSupportedIntegerDomain(result)) return undefined;
  return result;
}

function extractInlineExamples(value: unknown): Map<string, Record<string, unknown>> | null {
  const examples = new Map<string, Record<string, unknown>>();
  if (value === undefined) return examples;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    // External examples and references are treated as unavailable; never resolve them.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (!Object.hasOwn(entry, 'value')) continue;
    if (!record(entry.value)) return null;
    examples.set(name, entry.value);
  }
  return examples;
}

function extractRequestMedia(
  value: unknown,
  dialect: Dialect,
): { ok: true; media: MediaEntry | null } | { ok: false } {
  if (value === undefined) return { ok: true, media: null };
  if (!record(value) || !only(value, ['description', 'required', 'content'])) {
    return { ok: false };
  }
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  ) {
    return { ok: false };
  }
  const seen = new Set<string>();
  let jsonMedia: Record<string, unknown> | null = null;
  for (const key of Object.keys(value.content)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return { ok: false };
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    const media = value.content[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (canonical === 'application/json') jsonMedia = media;
  }
  if (!jsonMedia) return { ok: true, media: null };
  const schema = jsonMedia.schema;
  if (
    !record(schema) ||
    hasCompositionOrRef(schema) ||
    !only(schema, ['type', 'properties', 'required', 'additionalProperties']) ||
    schema.type !== 'object'
  ) {
    return { ok: false };
  }
  if (schema.properties !== undefined && !record(schema.properties)) return { ok: false };
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return { ok: false };
    const names = new Set<string>();
    for (const name of schema.required) {
      if (typeof name !== 'string' || names.has(name)) return { ok: false };
      names.add(name);
    }
  }
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== 'boolean'
  ) {
    return { ok: false };
  }
  const properties = new Map<string, NumericProperty>();
  const rawProps = (schema.properties as Record<string, unknown> | undefined) ?? {};
  for (const name of Object.keys(rawProps).sort(compareStrings)) {
    const property = extractNumericProperty(rawProps[name], dialect);
    if (property === undefined) return { ok: false };
    if (property) properties.set(name, property);
  }
  const examples = extractInlineExamples(jsonMedia.examples);
  if (!examples) return { ok: false };
  return { ok: true, media: { properties, examples } };
}

function extract(value: unknown): Map<string, OperationRequest> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !record(value.paths)
  ) {
    return null;
  }
  const dialect: Dialect | null = /^3\.0\.\d+$/.test(value.openapi)
    ? '3.0'
    : /^3\.1\.\d+$/.test(value.openapi)
      ? '3.1'
      : null;
  if (!dialect) return null;

  const result = new Map<string, OperationRequest>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    ) {
      return null;
    }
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
      ) {
        return null;
      }
      const request = extractRequestMedia(op.requestBody, dialect);
      if (!request.ok) return null;
      result.set(JSON.stringify([path, method]), { path, method, media: request.media });
    }
  }
  return result;
}

function matchesNumericType(value: unknown, type: 'number' | 'integer'): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  return type === 'number' || Number.isInteger(value);
}

function violatedBound(value: unknown, schema: NumericProperty): BoundKeyword | null {
  if (!matchesNumericType(value, schema.type)) return null;
  if (schema.minimum) {
    const ok = schema.minimum.exclusive
      ? value > schema.minimum.value
      : value >= schema.minimum.value;
    if (!ok) return schema.minimum.keyword;
  }
  if (schema.maximum) {
    const ok = schema.maximum.exclusive
      ? value < schema.maximum.value
      : value <= schema.maximum.value;
    if (!ok) return schema.maximum.keyword;
  }
  return null;
}

function conformsToNumericSchema(value: unknown, schema: NumericProperty): boolean {
  return matchesNumericType(value, schema.type) && violatedBound(value, schema) === null;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Checks whether retained inline `application/json` request examples newly violate direct
 * finite numeric bounds (`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`) in
 * the selected OpenAPI dialect. Performs no I/O, parsing, reference fetching or full schema
 * validation. Raw example and bound values are omitted from diagnostics.
 */
export function compareOpenApiRequestExampleBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION;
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
    if (!currentOperation || !oldOperation.media || !currentOperation.media) continue;
    for (const [exampleName, oldExample] of oldOperation.media.examples) {
      const currentExample = currentOperation.media.examples.get(exampleName);
      if (!currentExample) continue;
      for (const [property, currentProperty] of currentOperation.media.properties) {
        if (!Object.hasOwn(currentExample, property)) continue;
        const keyword = violatedBound(currentExample[property], currentProperty);
        if (!keyword) continue;
        const oldProperty = oldOperation.media.properties.get(property);
        if (
          oldProperty &&
          Object.hasOwn(oldExample, property) &&
          !conformsToNumericSchema(oldExample[property], oldProperty)
        ) {
          continue;
        }
        diagnostics.push({
          code: 'invalid-request-example-bound',
          path: oldOperation.path,
          method: oldOperation.method,
          mediaType: 'application/json',
          exampleName,
          property,
          keyword,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
