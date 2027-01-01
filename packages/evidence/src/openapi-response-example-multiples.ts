/**
 * A narrow offline check of retained inline JSON response examples against explicit integer
 * `multipleOf` constraints with positive safe integer divisors; no parsing, I/O or provenance
 * verification.
 */
export const OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];

export type MultipleInconclusiveReason =
  | 'unsupported-document'
  | 'unsupported-status'
  | 'ambiguous-media-type'
  | 'ambiguous-example-source'
  | 'unsupported-composition'
  | 'unsupported-reference'
  | 'unsupported-fraction'
  | 'unsupported-divisor'
  | 'unsupported-integer-range'
  | 'unsupported-schema'
  | 'incomplete-observation';

export type MultipleExampleSource = 'example' | 'examples';

export type MultipleDiagnostic =
  | {
      code: 'inconclusive';
      reason: MultipleInconclusiveReason;
    }
  | {
      code: 'invalid-response-example-multiple';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      exampleSource: MultipleExampleSource;
      exampleName: string | null;
      property: string;
      evidenceLevel: 'static_tool';
    };

export type OpenApiResponseExampleMultiplesResult = {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly MultipleDiagnostic[];
};

type ExtractFailure = { ok: false; reason: MultipleInconclusiveReason };
type ExtractSuccess<T> = { ok: true; value: T };
type ExtractResult<T> = ExtractSuccess<T> | ExtractFailure;

type PropertySchema = { kind: 'multipleOf'; divisor: number } | { kind: 'other' };

type InlineExample = {
  source: MultipleExampleSource;
  name: string | null;
  value: Record<string, unknown>;
};

type MediaEntry = {
  properties: Map<string, PropertySchema>;
  examples: Map<string, InlineExample>;
};

type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, MediaEntry>;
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

function hasComposition(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not')
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function extractPropertySchema(value: unknown): ExtractResult<PropertySchema> {
  if (!record(value)) return { ok: false, reason: 'unsupported-schema' };
  if (Object.hasOwn(value, '$ref')) return { ok: false, reason: 'unsupported-reference' };
  if (hasComposition(value)) return { ok: false, reason: 'unsupported-composition' };
  if (!Object.hasOwn(value, 'multipleOf')) {
    return { ok: true, value: { kind: 'other' } };
  }
  if (
    !only(value, [
      'type',
      'multipleOf',
      'minimum',
      'maximum',
      'exclusiveMinimum',
      'exclusiveMaximum',
    ])
  ) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (value.type !== 'integer') {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (value.minimum !== undefined && !isFiniteNumber(value.minimum)) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (value.maximum !== undefined && !isFiniteNumber(value.maximum)) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (
    value.exclusiveMinimum !== undefined &&
    typeof value.exclusiveMinimum !== 'boolean' &&
    !isFiniteNumber(value.exclusiveMinimum)
  ) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (
    value.exclusiveMaximum !== undefined &&
    typeof value.exclusiveMaximum !== 'boolean' &&
    !isFiniteNumber(value.exclusiveMaximum)
  ) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  const divisor = value.multipleOf;
  if (typeof divisor !== 'number' || !Number.isFinite(divisor) || divisor <= 0) {
    return { ok: false, reason: 'unsupported-divisor' };
  }
  if (!Number.isInteger(divisor)) {
    return { ok: false, reason: 'unsupported-fraction' };
  }
  if (!Number.isSafeInteger(divisor)) {
    return { ok: false, reason: 'unsupported-divisor' };
  }
  return { ok: true, value: { kind: 'multipleOf', divisor } };
}

function extractJsonObjectProperties(value: unknown): ExtractResult<Map<string, PropertySchema>> {
  if (!record(value)) return { ok: false, reason: 'unsupported-schema' };
  if (Object.hasOwn(value, '$ref')) return { ok: false, reason: 'unsupported-reference' };
  if (hasComposition(value)) return { ok: false, reason: 'unsupported-composition' };
  if (!only(value, ['type', 'properties', 'required', 'additionalProperties'])) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (value.type !== 'object' || !record(value.properties)) {
    return { ok: false, reason: 'unsupported-schema' };
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return { ok: false, reason: 'unsupported-schema' };
    const seen = new Set<string>();
    for (const item of value.required) {
      if (typeof item !== 'string' || seen.has(item)) {
        return { ok: false, reason: 'unsupported-schema' };
      }
      seen.add(item);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return { ok: false, reason: 'unsupported-schema' };
  }
  const properties = new Map<string, PropertySchema>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const schema = extractPropertySchema(value.properties[name]);
    if (!schema.ok) return schema;
    properties.set(name, schema.value);
  }
  return { ok: true, value: properties };
}

function extractMediaExamples(
  media: Record<string, unknown>,
): ExtractResult<Map<string, InlineExample>> {
  const hasSingular = Object.hasOwn(media, 'example');
  const hasPlural = Object.hasOwn(media, 'examples');
  if (hasSingular && hasPlural) {
    return { ok: false, reason: 'ambiguous-example-source' };
  }
  const examples = new Map<string, InlineExample>();
  if (hasSingular) {
    if (!record(media.example)) return { ok: false, reason: 'incomplete-observation' };
    examples.set('example:', { source: 'example', name: null, value: media.example });
    return { ok: true, value: examples };
  }
  if (!hasPlural || media.examples === undefined) {
    return { ok: true, value: examples };
  }
  if (!record(media.examples)) return { ok: false, reason: 'incomplete-observation' };
  for (const name of Object.keys(media.examples).sort(compareStrings)) {
    const entry = media.examples[name];
    if (!record(entry)) return { ok: false, reason: 'incomplete-observation' };
    // External examples and references are treated as unavailable; never resolve them.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (!only(entry, ['summary', 'description', 'value'])) {
      return { ok: false, reason: 'incomplete-observation' };
    }
    if (entry.summary !== undefined && typeof entry.summary !== 'string') {
      return { ok: false, reason: 'incomplete-observation' };
    }
    if (entry.description !== undefined && typeof entry.description !== 'string') {
      return { ok: false, reason: 'incomplete-observation' };
    }
    if (!Object.hasOwn(entry, 'value')) continue;
    if (!record(entry.value)) return { ok: false, reason: 'incomplete-observation' };
    examples.set(`examples:${name}`, { source: 'examples', name, value: entry.value });
  }
  return { ok: true, value: examples };
}

function validateExampleValues(
  properties: Map<string, PropertySchema>,
  examples: Map<string, InlineExample>,
): MultipleInconclusiveReason | null {
  for (const example of examples.values()) {
    for (const [property, schema] of properties) {
      if (schema.kind !== 'multipleOf') continue;
      if (!Object.hasOwn(example.value, property)) continue;
      const value = example.value[property];
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) return 'unsupported-integer-range';
        if (!Number.isInteger(value)) return 'unsupported-fraction';
        if (!Number.isSafeInteger(value)) return 'unsupported-integer-range';
      }
    }
  }
  return null;
}

function extractResponseContent(value: unknown): ExtractResult<MediaEntry | null> {
  if (value === undefined) return { ok: true, value: null };
  if (!record(value)) return { ok: false, reason: 'incomplete-observation' };
  const seen = new Set<string>();
  let jsonMedia: Record<string, unknown> | null = null;
  for (const key of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) {
      return { ok: false, reason: 'ambiguous-media-type' };
    }
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return { ok: false, reason: 'ambiguous-media-type' };
    seen.add(canonical);
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false, reason: 'incomplete-observation' };
    }
    if (canonical === 'application/json') jsonMedia = media;
  }
  if (!jsonMedia) return { ok: true, value: null };
  const properties = extractJsonObjectProperties(jsonMedia.schema);
  if (!properties.ok) return properties;
  const examples = extractMediaExamples(jsonMedia);
  if (!examples.ok) return examples;
  const valueError = validateExampleValues(properties.value, examples.value);
  if (valueError) return { ok: false, reason: valueError };
  return { ok: true, value: { properties: properties.value, examples: examples.value } };
}

function extractResponses(value: unknown): ExtractResult<Map<string, MediaEntry>> {
  if (!record(value)) return { ok: false, reason: 'incomplete-observation' };
  const result = new Map<string, MediaEntry>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
    if (!/^[1-5][0-9]{2}$/.test(status)) {
      return { ok: false, reason: 'unsupported-status' };
    }
    const response = value[status];
    if (!record(response)) return { ok: false, reason: 'incomplete-observation' };
    if (Object.hasOwn(response, '$ref')) {
      return { ok: false, reason: 'unsupported-reference' };
    }
    if (
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    ) {
      return { ok: false, reason: 'incomplete-observation' };
    }
    if (!status.startsWith('2')) continue;
    const content = extractResponseContent(response.content);
    if (!content.ok) return content;
    if (content.value) result.set(status, content.value);
  }
  return { ok: true, value: result };
}

function extract(value: unknown): ExtractResult<Map<string, OperationResponses>> {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return { ok: false, reason: 'unsupported-document' };
  }
  const result = new Map<string, OperationResponses>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    ) {
      return { ok: false, reason: 'unsupported-document' };
    }
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (!record(op)) return { ok: false, reason: 'unsupported-document' };
      // Request bodies and unsupported operation keywords are never reinterpreted.
      if (Object.hasOwn(op, 'requestBody')) {
        return { ok: false, reason: 'incomplete-observation' };
      }
      if (
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return { ok: false, reason: 'incomplete-observation' };
      }
      const responses = extractResponses(op.responses);
      if (!responses.ok) return responses;
      result.set(JSON.stringify([path, method]), { path, method, responses: responses.value });
    }
  }
  return { ok: true, value: result };
}

function conformsToMultiple(value: unknown, divisor: number): boolean {
  // Never coerce strings, booleans, null, arrays or objects to numbers.
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return false;
  return value % divisor === 0;
}

function inconclusive(reason: MultipleInconclusiveReason): OpenApiResponseExampleMultiplesResult {
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive', reason }],
  };
}

/**
 * Checks whether retained inline JSON response examples conform to declared `multipleOf`
 * constraints on integer top-level success-response properties with positive safe integer
 * divisors. Caller-decoded inputs must already carry verified provenance before assigning
 * `static_tool` downstream; this helper performs no I/O, network access or parsing.
 */
export function compareOpenApiResponseExampleMultiples(
  before: unknown,
  after: unknown,
): OpenApiResponseExampleMultiplesResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  if (!oldOperations.ok) return inconclusive(oldOperations.reason);
  const newOperations = extract(after);
  if (!newOperations.ok) return inconclusive(newOperations.reason);

  const diagnostics: Extract<MultipleDiagnostic, { code: 'invalid-response-example-multiple' }>[] =
    [];

  for (const [opKey, oldOperation] of oldOperations.value) {
    const currentOperation = newOperations.value.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldMedia] of oldOperation.responses) {
      const currentMedia = currentOperation.responses.get(status);
      if (!currentMedia) continue;
      for (const [exampleKey, oldExample] of oldMedia.examples) {
        const currentExample = currentMedia.examples.get(exampleKey);
        if (!currentExample) continue;
        for (const [property, currentProperty] of currentMedia.properties) {
          if (currentProperty.kind !== 'multipleOf') continue;
          if (!Object.hasOwn(currentExample.value, property)) continue;
          if (conformsToMultiple(currentExample.value[property], currentProperty.divisor)) continue;
          const oldProperty = oldMedia.properties.get(property);
          const hadInvalidBefore =
            oldProperty?.kind === 'multipleOf' &&
            Object.hasOwn(oldExample.value, property) &&
            !conformsToMultiple(oldExample.value[property], oldProperty.divisor);
          if (hadInvalidBefore) continue;
          diagnostics.push({
            code: 'invalid-response-example-multiple',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType: 'application/json',
            exampleSource: currentExample.source,
            exampleName: currentExample.name,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.status, b.status) ||
      compareStrings(a.exampleSource, b.exampleSource) ||
      compareStrings(a.exampleName ?? '', b.exampleName ?? '') ||
      compareStrings(a.property, b.property),
  );

  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_MULTIPLES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
