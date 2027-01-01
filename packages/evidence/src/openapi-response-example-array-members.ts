/** A narrow offline check of retained inline JSON response arrays against primitive item enums. */
export const OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const scalarTypes = ['string', 'integer', 'number', 'boolean', 'null'] as const;
type Method = (typeof methods)[number];
type ScalarType = (typeof scalarTypes)[number];
type PropertySchema =
  { kind: 'array-enum'; type: ScalarType; values: Set<string> } | { kind: 'other' };
type MediaEntry = {
  properties: Map<string, PropertySchema>;
  examples: Map<string, Record<string, unknown>>;
};
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, MediaEntry>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-response-example-array-enum';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      exampleName: string;
      property: string;
      indices: number[];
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

function isScalarType(value: unknown): value is ScalarType {
  return typeof value === 'string' && (scalarTypes as readonly string[]).includes(value);
}

function matchesScalarType(value: unknown, type: ScalarType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

function scalarKey(value: unknown): string | null {
  if (typeof value === 'string') return `string:${value}`;
  if (typeof value === 'boolean') return `boolean:${String(value)}`;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `number:${Object.is(value, -0) ? '0' : String(value)}`;
  }
  if (value === null) return 'null:null';
  return null;
}

function conformsToEnum(
  value: unknown,
  schema: { type: ScalarType; values: Set<string> },
): boolean {
  if (!matchesScalarType(value, schema.type)) return false;
  const key = scalarKey(value);
  return key !== null && schema.values.has(key);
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

function extractPropertySchema(value: unknown): PropertySchema | null {
  if (!record(value) || hasCompositionOrRef(value)) return null;
  if (value.type !== 'array') return { kind: 'other' };
  if (!only(value, ['type', 'items']) || !record(value.items) || hasCompositionOrRef(value.items))
    return null;
  const item = value.items;
  if (!Object.hasOwn(item, 'enum')) return { kind: 'other' };
  if (!only(item, ['type', 'enum']) || !isScalarType(item.type)) return null;
  if (!Array.isArray(item.enum) || item.enum.length === 0) return null;
  const seen = new Set<string>();
  for (const entry of item.enum) {
    if (!matchesScalarType(entry, item.type)) return null;
    const key = scalarKey(entry);
    if (key === null || seen.has(key)) return null;
    seen.add(key);
  }
  return { kind: 'array-enum', type: item.type, values: seen };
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

function extractResponseContent(
  value: unknown,
): { ok: true; media: MediaEntry | null } | { ok: false } {
  if (value === undefined) return { ok: true, media: null };
  if (!record(value)) return { ok: false };
  const seen = new Set<string>();
  let jsonMedia: Record<string, unknown> | null = null;
  for (const key of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return { ok: false };
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    const media = value[key];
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

function extractResponses(value: unknown): Map<string, MediaEntry> | null {
  if (!record(value)) return null;
  const result = new Map<string, MediaEntry>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    ) {
      return null;
    }
    if (!status.startsWith('2')) continue;
    const content = extractResponseContent(response.content);
    if (!content.ok) return null;
    if (content.media) result.set(status, content.media);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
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
  const result = new Map<string, OperationResponses>();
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
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameJsonValue(value, b[index]))
    );
  }
  if (!record(a) || !record(b)) return false;
  const aKeys = Object.keys(a).sort(compareStrings);
  const bKeys = Object.keys(b).sort(compareStrings);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key, index) => key === bKeys[index] && sameJsonValue(a[key], b[key]))
  );
}

/**
 * Checks retained inline JSON response arrays against primitive item enums when the example
 * array is unchanged. Caller-decoded inputs must already carry verified provenance before
 * assigning `static_tool` downstream; this helper performs no I/O or parsing.
 */
export function compareOpenApiResponseExampleArrayMembers(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION;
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
    if (!currentOperation) continue;
    for (const [status, oldMedia] of oldOperation.responses) {
      const currentMedia = currentOperation.responses.get(status);
      if (!currentMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const currentExample = currentMedia.examples.get(exampleName);
        if (!currentExample) continue;
        for (const [property, currentProperty] of currentMedia.properties) {
          if (currentProperty.kind !== 'array-enum') continue;
          const oldValue = oldExample[property];
          const currentValue = currentExample[property];
          if (
            !Array.isArray(oldValue) ||
            !Array.isArray(currentValue) ||
            !sameJsonValue(oldValue, currentValue)
          )
            continue;
          const oldProperty = oldMedia.properties.get(property);
          const oldSchema = oldProperty?.kind === 'array-enum' ? oldProperty : null;
          const indices: number[] = [];
          for (let index = 0; index < currentValue.length; index++) {
            const value = currentValue[index];
            if (conformsToEnum(value, currentProperty)) continue;
            const wasInvalid = oldSchema === null || !conformsToEnum(oldValue[index], oldSchema);
            if (!wasInvalid) indices.push(index);
          }
          if (indices.length === 0) continue;
          diagnostics.push({
            code: 'invalid-response-example-array-enum',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType: 'application/json',
            exampleName,
            property,
            indices,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_ARRAY_MEMBERS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
