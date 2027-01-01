/** A narrow offline check of retained inline JSON request examples for required top-level properties; no parsing or provenance verification. */
export const OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];

type MediaEntry = {
  required: Set<string>;
  examples: Map<string, Record<string, unknown>>;
};

type OperationRequests = {
  path: string;
  method: Method;
  media: Map<string, MediaEntry>;
};

export type OpenApiRequestExampleRequiredDiagnostic =
  | { code: 'inconclusive' }
  | {
      code:
        | 'request-example-missing-newly-required-property'
        | 'request-example-dropped-required-property';
      path: string;
      method: Method;
      mediaType: string;
      exampleName: string;
      property: string;
      evidenceLevel: 'static_tool';
    };

const COMPOSITION_OR_REF_KEYS = [
  '$ref',
  '$dynamicRef',
  'oneOf',
  'anyOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'dependentRequired',
  'dependentSchemas',
  'dependencies',
] as const;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const sortedMethods = [...methods].sort(compareStrings);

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
  return COMPOSITION_OR_REF_KEYS.some((key) => Object.hasOwn(value, key));
}

function isJsonMediaType(canonical: string): boolean {
  return (
    canonical === 'application/json' ||
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+\+json$/.test(canonical)
  );
}

function extractEffectiveRequired(schema: unknown): Set<string> | null {
  if (
    !record(schema) ||
    hasCompositionOrRef(schema) ||
    !only(schema, [
      'type',
      'properties',
      'required',
      'additionalProperties',
      'description',
      'title',
    ])
  ) {
    return null;
  }
  if (schema.type !== 'object') return null;
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== 'boolean'
  ) {
    return null;
  }
  if (schema.description !== undefined && typeof schema.description !== 'string') return null;
  if (schema.title !== undefined && typeof schema.title !== 'string') return null;

  const readOnlyProps = new Set<string>();
  if (schema.properties !== undefined) {
    if (!record(schema.properties)) return null;
    for (const propName of Object.keys(schema.properties)) {
      const propSchema = schema.properties[propName];
      if (!record(propSchema) || hasCompositionOrRef(propSchema)) return null;
      if (propSchema.readOnly !== undefined && typeof propSchema.readOnly !== 'boolean') {
        return null;
      }
      if (propSchema.writeOnly !== undefined && typeof propSchema.writeOnly !== 'boolean') {
        return null;
      }
      if (propSchema.readOnly === true) readOnlyProps.add(propName);
    }
  }

  const required = new Set<string>();
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return null;
    const seen = new Set<string>();
    for (const item of schema.required) {
      if (typeof item !== 'string' || seen.has(item)) return null;
      seen.add(item);
      if (!readOnlyProps.has(item)) required.add(item);
    }
  }
  return required;
}

function extractInlineExamples(value: unknown): Map<string, Record<string, unknown>> | null {
  const examples = new Map<string, Record<string, unknown>>();
  if (value === undefined) return examples;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) return null;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (entry.summary !== undefined && typeof entry.summary !== 'string') return null;
    if (entry.description !== undefined && typeof entry.description !== 'string') return null;
    if (!Object.hasOwn(entry, 'value') || !record(entry.value)) return null;
    examples.set(name, entry.value);
  }
  return examples;
}

function extractRequestBody(value: unknown): Map<string, MediaEntry> | null {
  const result = new Map<string, MediaEntry>();
  if (value === undefined) return result;
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  ) {
    return null;
  }
  const entries = Object.keys(value.content).map((raw) => ({
    raw,
    canonical: raw.toLowerCase(),
  }));
  const seen = new Set<string>();
  for (const { raw, canonical } of entries) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(raw)) return null;
    if (seen.has(canonical)) return null;
    seen.add(canonical);
  }
  entries.sort((a, b) => compareStrings(a.canonical, b.canonical));
  for (const { raw, canonical } of entries) {
    const media = value.content[raw];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return null;
    }
    if (Object.hasOwn(media, 'example') && Object.hasOwn(media, 'examples')) return null;
    if (!isJsonMediaType(canonical)) continue;
    const required = extractEffectiveRequired(media.schema);
    if (!required) return null;
    const examples = extractInlineExamples(media.examples);
    if (!examples) return null;
    result.set(canonical, { required, examples });
  }
  return result;
}

function extract(value: unknown): Map<string, OperationRequests> | null {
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
  const result = new Map<string, OperationRequests>();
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
    for (const method of sortedMethods) {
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
      const media = extractRequestBody(op.requestBody);
      if (!media) return null;
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION;
  status: 'inconclusive';
  diagnostics: readonly OpenApiRequestExampleRequiredDiagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Checks whether retained inline JSON request examples lose required top-level properties
 * after an operation changes, excluding `readOnly` properties and treating explicit `null`
 * as present. Caller-decoded inputs must already carry verified provenance before assigning
 * `static_tool` downstream; this helper performs no I/O or parsing.
 */
export function compareOpenApiRequestExampleRequired(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly OpenApiRequestExampleRequiredDiagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: OpenApiRequestExampleRequiredDiagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [mediaType, oldMedia] of oldOperation.media) {
      const currentMedia = currentOperation.media.get(mediaType);
      if (!currentMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const currentExample = currentMedia.examples.get(exampleName);
        if (!currentExample) continue;
        for (const property of [...currentMedia.required].sort(compareStrings)) {
          if (Object.hasOwn(currentExample, property)) continue;
          const wasRequired = oldMedia.required.has(property);
          const wasPresent = Object.hasOwn(oldExample, property);
          if (wasRequired && !wasPresent) continue;
          diagnostics.push({
            code: wasRequired
              ? 'request-example-dropped-required-property'
              : 'request-example-missing-newly-required-property',
            path: oldOperation.path,
            method: oldOperation.method,
            mediaType,
            exampleName,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_REQUIRED_VERSION,
    status: 'complete',
    diagnostics,
  };
}
