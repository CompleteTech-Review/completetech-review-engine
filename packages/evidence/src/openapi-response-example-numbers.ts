/** A narrow offline check of retained inline JSON response examples against numeric bounds. */
export const OPENAPI_RESPONSE_EXAMPLE_NUMBERS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Keyword = 'minimum' | 'maximum' | 'exclusiveMinimum' | 'exclusiveMaximum';
type NumericSchema =
  | { kind: 'bounds'; type: 'integer' | 'number'; bounds: Partial<Record<Keyword, number>> }
  | { kind: 'other' };
type MediaEntry = {
  properties: Map<string, NumericSchema>;
  examples: Map<string, Record<string, unknown>>;
};
type Operation = { path: string; method: Method; responses: Map<string, MediaEntry> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-response-example-number';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      exampleName: string;
      property: string;
      keyword: Keyword;
      location: string;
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

function extractProperty(value: unknown): NumericSchema | null {
  if (!record(value)) return null;
  if (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not')
  )
    return null;
  const keywords: Keyword[] = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'];
  if (!keywords.some((key) => Object.hasOwn(value, key))) return { kind: 'other' };
  if ((value.type !== 'integer' && value.type !== 'number') || !only(value, ['type', ...keywords]))
    return null;
  const bounds: Partial<Record<Keyword, number>> = {};
  for (const keyword of keywords) {
    if (Object.hasOwn(value, keyword)) {
      const boundValue = value[keyword];
      if (typeof boundValue !== 'number' || !Number.isFinite(boundValue)) return null;
      bounds[keyword] = boundValue;
    }
  }
  const lower = Math.max(bounds.minimum ?? -Infinity, bounds.exclusiveMinimum ?? -Infinity);
  const upper = Math.min(bounds.maximum ?? Infinity, bounds.exclusiveMaximum ?? Infinity);
  const lowerIsStrict =
    bounds.exclusiveMinimum !== undefined &&
    bounds.exclusiveMinimum >= (bounds.minimum ?? -Infinity);
  const upperIsStrict =
    bounds.exclusiveMaximum !== undefined &&
    bounds.exclusiveMaximum <= (bounds.maximum ?? Infinity);
  if (lower > upper || (lower === upper && (lowerIsStrict || upperIsStrict))) return null;
  return { kind: 'bounds', type: value.type, bounds };
}

function extractExamples(value: unknown): Map<string, Record<string, unknown>> | null {
  const result = new Map<string, Record<string, unknown>>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (Object.hasOwn(entry, 'value')) {
      if (!record(entry.value)) return null;
      result.set(name, entry.value);
    }
  }
  return result;
}

function extractDocument(value: unknown): Map<string, Operation> | null {
  const methodSet: readonly string[] = methods;
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.openapi !== '3.1.0' &&
      (typeof value.openapi !== 'string' || !/^3\.1\.\d+$/.test(value.openapi))) ||
    !record(value.paths)
  )
    return null;
  const operations = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methodSet])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        !record(operation.responses)
      )
        return null;
      const responses = new Map<string, MediaEntry>();
      for (const status of Object.keys(operation.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        if (!status.startsWith('2')) continue;
        const response = operation.responses[status];
        if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
          return null;
        if (response.content === undefined) continue;
        if (!record(response.content)) return null;
        let json: Record<string, unknown> | null = null;
        const mediaSeen = new Set<string>();
        for (const mediaType of Object.keys(response.content)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const canonical = mediaType.toLowerCase();
          if (mediaSeen.has(canonical)) return null;
          mediaSeen.add(canonical);
          const media = response.content[mediaType];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          if (canonical === 'application/json') json = media;
        }
        if (!json) continue;
        const schema = json.schema;
        if (
          !record(schema) ||
          Object.hasOwn(schema, '$ref') ||
          Object.hasOwn(schema, 'oneOf') ||
          Object.hasOwn(schema, 'anyOf') ||
          Object.hasOwn(schema, 'allOf') ||
          Object.hasOwn(schema, 'not') ||
          !only(schema, ['type', 'properties', 'required', 'additionalProperties']) ||
          schema.type !== 'object' ||
          !record(schema.properties)
        )
          return null;
        const properties = new Map<string, NumericSchema>();
        for (const name of Object.keys(schema.properties).sort(compareStrings)) {
          const property = extractProperty(schema.properties[name]);
          if (!property) return null;
          properties.set(name, property);
        }
        const examples = extractExamples(json.examples);
        if (!examples) return null;
        responses.set(status, { properties, examples });
      }
      operations.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return operations;
}

function valid(value: unknown, schema: Extract<NumericSchema, { kind: 'bounds' }>): boolean {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    (schema.type === 'integer' && !Number.isInteger(value))
  )
    return true;
  const b = schema.bounds;
  return (
    (b.minimum === undefined || value >= b.minimum) &&
    (b.maximum === undefined || value <= b.maximum) &&
    (b.exclusiveMinimum === undefined || value > b.exclusiveMinimum) &&
    (b.exclusiveMaximum === undefined || value < b.exclusiveMaximum)
  );
}

function location(
  path: string,
  method: Method,
  status: string,
  property: string,
  keyword: Keyword,
): string {
  const escape = (part: string) => part.replace(/~/g, '~0').replace(/\//g, '~1');
  return `/paths/${escape(path)}/${method}/responses/${status}/content/application~1json/schema/properties/${escape(property)}/${keyword}`;
}

/** Checks retained inline named JSON response examples against explicit OpenAPI 3.1 numeric bounds. */
export function compareOpenApiResponseExampleNumbers(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_NUMBERS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extractDocument(before);
  const newOperations = extractDocument(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_NUMBERS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    for (const [status, oldMedia] of oldOperation.responses) {
      const currentMedia = currentOperation.responses.get(status);
      if (!currentMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const currentExample = currentMedia.examples.get(exampleName);
        if (!currentExample) continue;
        for (const [property, schema] of currentMedia.properties) {
          if (
            schema.kind !== 'bounds' ||
            !Object.hasOwn(currentExample, property) ||
            !Object.hasOwn(oldExample, property)
          )
            continue;
          const oldSchema = oldMedia.properties.get(property);
          if (
            (oldSchema?.kind === 'bounds' && !valid(oldExample[property], oldSchema)) ||
            typeof oldExample[property] !== 'number' ||
            !Number.isFinite(oldExample[property]) ||
            oldExample[property] !== currentExample[property]
          )
            continue;
          for (const keyword of [
            'minimum',
            'maximum',
            'exclusiveMinimum',
            'exclusiveMaximum',
          ] as const) {
            const boundValue = schema.bounds[keyword];
            if (boundValue === undefined) continue;
            const number = currentExample[property];
            const violated =
              typeof number === 'number' &&
              Number.isFinite(number) &&
              (keyword === 'minimum'
                ? number < boundValue
                : keyword === 'maximum'
                  ? number > boundValue
                  : keyword === 'exclusiveMinimum'
                    ? number <= boundValue
                    : number >= boundValue);
            if (violated)
              diagnostics.push({
                code: 'invalid-response-example-number',
                path: oldOperation.path,
                method: oldOperation.method,
                status,
                mediaType: 'application/json',
                exampleName,
                property,
                keyword,
                location: location(
                  oldOperation.path,
                  oldOperation.method,
                  status,
                  property,
                  keyword,
                ),
                evidenceLevel: 'static_tool',
              });
          }
        }
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return 0;
    return (
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.status, b.status) ||
      compareStrings(a.exampleName, b.exampleName) ||
      compareStrings(a.property, b.property) ||
      ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].indexOf(a.keyword) -
        ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'].indexOf(b.keyword)
    );
  });
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_NUMBERS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
