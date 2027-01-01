/** A narrow offline check of retained inline JSON response examples against closed object schemas; no parsing or provenance verification. */
export const OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION = '1.0.0';

const MAX_VISITED = 20000;
const MAX_DEPTH = 16;
const MAX_KEYS = 1000;
const MAX_STRING_LENGTH = 512;
const MAX_OPERATION_ID_LENGTH = 128;
const MAX_DIAGNOSTICS = 1000;

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];

type ObjectSchema = {
  declaredProperties: Set<string>;
  closed: boolean;
};

type MediaEntry = {
  schema: ObjectSchema;
  examples: Map<string, Set<string>>;
};

type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, MediaEntry>;
};

export type OpenApiResponseExampleObjectClosureDiagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'forbidden-response-example-property';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      exampleName: string;
      property: string;
      evidenceLevel: 'static_tool';
    };

export type OpenApiResponseExampleObjectClosureResult = {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiResponseExampleObjectClosureDiagnostic[];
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
    if (++count > MAX_VISITED || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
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

function hasUnsupportedSchemaKeyword(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf') ||
    Object.hasOwn(value, 'not') ||
    Object.hasOwn(value, 'patternProperties') ||
    Object.hasOwn(value, 'unevaluatedProperties')
  );
}

function extractObjectSchema(value: unknown): ObjectSchema | null {
  if (
    !record(value) ||
    hasUnsupportedSchemaKeyword(value) ||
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
  const declaredProperties = new Set<string>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const propSchema = value.properties[name];
    if (!record(propSchema) || hasUnsupportedSchemaKeyword(propSchema)) return null;
    declaredProperties.add(name);
  }
  return {
    declaredProperties,
    closed: value.additionalProperties === false,
  };
}

function extractInlineExamplePropertyNames(value: unknown): Map<string, Set<string>> | null {
  const examples = new Map<string, Set<string>>();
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
    // Retain property names only; never retain example field values.
    examples.set(name, new Set(Object.keys(entry.value).sort(compareStrings)));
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
  const schema = extractObjectSchema(jsonMedia.schema);
  if (!schema) return { ok: false };
  const examples = extractInlineExamplePropertyNames(jsonMedia.examples);
  if (!examples) return { ok: false };
  return { ok: true, media: { schema, examples } };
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
          (typeof op.operationId !== 'string' || op.operationId.length > MAX_OPERATION_ID_LENGTH))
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

function inconclusive(): OpenApiResponseExampleObjectClosureResult {
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

function compareDiagnostics(
  a: OpenApiResponseExampleObjectClosureDiagnostic,
  b: OpenApiResponseExampleObjectClosureDiagnostic,
): number {
  if (a.code === 'inconclusive' || b.code === 'inconclusive') {
    return compareStrings(a.code, b.code);
  }
  return (
    compareStrings(a.path, b.path) ||
    compareStrings(a.method, b.method) ||
    compareStrings(a.status, b.status) ||
    compareStrings(a.exampleName, b.exampleName) ||
    compareStrings(a.property, b.property)
  );
}

/**
 * Checks whether retained inline named JSON response examples start containing undeclared
 * properties when an inline object schema becomes closed (`additionalProperties: false`) or
 * drops a declared field. Caller-decoded inputs must already carry verified provenance before
 * assigning `static_tool` downstream; this helper performs no I/O, parsing or runtime checks.
 */
export function compareOpenApiResponseExampleObjectClosure(
  before: unknown,
  after: unknown,
): OpenApiResponseExampleObjectClosureResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: OpenApiResponseExampleObjectClosureDiagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldMedia] of oldOperation.responses) {
      const currentMedia = currentOperation.responses.get(status);
      if (!currentMedia || !currentMedia.schema.closed) continue;
      for (const [exampleName, oldExampleProps] of oldMedia.examples) {
        const currentExampleProps = currentMedia.examples.get(exampleName);
        if (!currentExampleProps) continue;
        for (const property of currentExampleProps) {
          if (currentMedia.schema.declaredProperties.has(property)) continue;
          const wasForbiddenBefore =
            oldMedia.schema.closed &&
            oldExampleProps.has(property) &&
            !oldMedia.schema.declaredProperties.has(property);
          if (wasForbiddenBefore) continue;
          if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusive();
          diagnostics.push({
            code: 'forbidden-response-example-property',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType: 'application/json',
            exampleName,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_OBJECT_CLOSURE_VERSION,
    status: 'complete',
    diagnostics,
  };
}
