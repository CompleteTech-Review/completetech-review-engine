/** A narrow offline check of retained inline JSON request examples against array minItems/maxItems; no parsing or provenance verification. */
export const OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION = '1.0.0';

const MAX_NODES = 20000;
const MAX_DEPTH = 16;
const MAX_KEYS = 1000;
const MAX_STRING_LENGTH = 512;
const MAX_DIAGNOSTICS = 1000;

const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'] as const;
type Method = (typeof methods)[number];

type PropertySchema = { kind: 'array'; minItems?: number; maxItems?: number } | { kind: 'other' };

type MediaEntry = {
  properties: Map<string, PropertySchema>;
  examples: Map<string, Record<string, unknown>>;
};

type OperationRequest = {
  path: string;
  method: Method;
  requestMedia: MediaEntry | null;
};

type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-request-example-array-min-items' | 'invalid-request-example-array-max-items';
      path: string;
      method: Method;
      mediaType: 'application/json';
      exampleName: string;
      property: string;
      limit: number;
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
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (
      keys.length > MAX_KEYS ||
      (Array.isArray(v) && (v.length > MAX_KEYS || keys.length !== v.length))
    ) {
      throw new Error('invalid or oversized input');
    }
    for (const key of keys) {
      if (key.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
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
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not')
  );
}

function isArrayBound(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function extractPropertySchema(value: unknown): PropertySchema | null {
  if (!record(value) || hasCompositionOrRef(value)) return null;
  if (value.type !== 'array') {
    if (Object.hasOwn(value, 'minItems') || Object.hasOwn(value, 'maxItems')) return null;
    return { kind: 'other' };
  }
  if (!only(value, ['type', 'items', 'minItems', 'maxItems', 'uniqueItems', 'default'])) {
    return null;
  }
  if (Object.hasOwn(value, 'items')) {
    if (!record(value.items) || hasCompositionOrRef(value.items)) return null;
  }
  let minItems: number | undefined;
  let maxItems: number | undefined;
  if (Object.hasOwn(value, 'minItems')) {
    if (!isArrayBound(value.minItems)) return null;
    minItems = value.minItems;
  }
  if (Object.hasOwn(value, 'maxItems')) {
    if (!isArrayBound(value.maxItems)) return null;
    maxItems = value.maxItems;
  }
  if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) return null;
  const schema: PropertySchema = { kind: 'array' };
  if (minItems !== undefined) schema.minItems = minItems;
  if (maxItems !== undefined) schema.maxItems = maxItems;
  return schema;
}

function extractJsonObjectProperties(value: unknown): Map<string, PropertySchema> | null {
  if (
    !record(value) ||
    hasCompositionOrRef(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties'])
  ) {
    return null;
  }
  if (value.type !== 'object' || !record(value.properties)) return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const item of value.required) {
      if (typeof item !== 'string' || seen.has(item)) return null;
      seen.add(item);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return null;
  }
  const properties = new Map<string, PropertySchema>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const schema = extractPropertySchema(value.properties[name]);
    if (!schema) return null;
    properties.set(name, schema);
  }
  return properties;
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

function extractRequestBody(
  value: unknown,
): { ok: true; media: MediaEntry | null } | { ok: false } {
  if (value === undefined) return { ok: true, media: null };
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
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
  const properties = extractJsonObjectProperties(jsonMedia.schema);
  if (!properties) return { ok: false };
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
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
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
      const requestBody = extractRequestBody(op.requestBody);
      if (!requestBody.ok) return null;
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        requestMedia: requestBody.media,
      });
    }
  }
  return result;
}

function arrayCountViolation(
  value: unknown,
  schema: PropertySchema | undefined,
): 'min' | 'max' | null {
  if (schema?.kind !== 'array' || !Array.isArray(value)) return null;
  if (schema.minItems !== undefined && value.length < schema.minItems) return 'min';
  if (schema.maxItems !== undefined && value.length > schema.maxItems) return 'max';
  return null;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Checks whether retained inline JSON request examples satisfy declared `minItems` and
 * `maxItems` bounds on retained top-level array properties. Caller-decoded inputs must
 * already carry verified provenance before assigning `static_tool` downstream; this
 * helper performs no I/O, parsing, item validation or reference resolution.
 */
export function compareOpenApiRequestExampleArrayCounts(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION;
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
    if (!currentOperation || !oldOperation.requestMedia || !currentOperation.requestMedia) continue;
    const oldMedia = oldOperation.requestMedia;
    const currentMedia = currentOperation.requestMedia;
    for (const [exampleName, oldExample] of oldMedia.examples) {
      const currentExample = currentMedia.examples.get(exampleName);
      if (!currentExample) continue;
      for (const [property, currentProperty] of currentMedia.properties) {
        if (currentProperty.kind !== 'array') continue;
        if (!Object.hasOwn(currentExample, property)) continue;
        const violation = arrayCountViolation(currentExample[property], currentProperty);
        if (!violation) continue;
        const oldProperty = oldMedia.properties.get(property);
        const hadInvalidBefore =
          Object.hasOwn(oldExample, property) &&
          arrayCountViolation(oldExample[property], oldProperty) !== null;
        if (hadInvalidBefore) continue;
        if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusive();
        diagnostics.push({
          code:
            violation === 'min'
              ? 'invalid-request-example-array-min-items'
              : 'invalid-request-example-array-max-items',
          path: oldOperation.path,
          method: oldOperation.method,
          mediaType: 'application/json',
          exampleName,
          property,
          limit: violation === 'min' ? currentProperty.minItems! : currentProperty.maxItems!,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_ARRAY_COUNTS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
