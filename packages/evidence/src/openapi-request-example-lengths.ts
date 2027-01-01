/** A narrow comparison of retained inline OpenAPI JSON request examples against string lengths. */
export const OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type StringSchema = { minLength: number; maxLength: number | null };
type Operation = {
  path: string;
  method: Method;
  media: Map<
    string,
    { properties: Map<string, StringSchema>; examples: Map<string, Map<string, string>> }
  >;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'invalid-request-example-string-length';
      path: string;
      method: Method;
      mediaType: string;
      exampleName: string;
      property: string;
      limit: 'minLength' | 'maxLength';
      valueLength: number;
      constraint: number;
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

// Traverse ignored data too, bounding work and refusing non-JSON object graphs.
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

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function extractExamples(value: unknown): Map<string, Map<string, string>> | null {
  const result = new Map<string, Map<string, string>>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  for (const name of Object.keys(value).sort(compareStrings)) {
    const entry = value[name];
    if (!record(entry)) return null;
    // We cannot compare what an external example or reference resolves to.
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) return null;
    if (!only(entry, ['summary', 'description', 'value'])) return null;
    if (
      (entry.summary !== undefined && typeof entry.summary !== 'string') ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    if (!Object.hasOwn(entry, 'value')) return null;
    if (!record(entry.value)) return null;
    const properties = new Map<string, string>();
    for (const property of Object.keys(entry.value).sort(compareStrings)) {
      const propertyValue = entry.value[property];
      if (typeof propertyValue === 'string') properties.set(property, propertyValue);
    }
    result.set(name, properties);
  }
  return result;
}

function extractProperties(value: unknown): Map<string, StringSchema> | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const names = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || names.has(name)) return null;
      names.add(name);
    }
  }
  const result = new Map<string, StringSchema>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const schema = value.properties[name];
    if (!record(schema)) return null;
    if (schema.type !== 'string') {
      if (
        !only(schema, ['type']) ||
        typeof schema.type !== 'string' ||
        ['object', 'array'].includes(schema.type)
      )
        return null;
      continue;
    }
    if (!only(schema, ['type', 'minLength', 'maxLength'])) return null;
    if (
      (schema.minLength !== undefined && !validLimit(schema.minLength)) ||
      (schema.maxLength !== undefined && !validLimit(schema.maxLength))
    )
      return null;
    const minLength = (schema.minLength as number | undefined) ?? 0;
    const maxLength = (schema.maxLength as number | undefined) ?? null;
    if (maxLength !== null && minLength > maxLength) return null;
    result.set(name, { minLength, maxLength });
  }
  return result;
}

function extractMedia(value: unknown): Operation['media'] | null {
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return null;
  const result: Operation['media'] = new Map();
  for (const mediaType of Object.keys(value.content).sort(compareStrings)) {
    if (mediaType !== 'application/json') continue;
    const media = value.content[mediaType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (media.example !== undefined) return null; // Only named examples are compared.
    const properties = extractProperties(media.schema);
    const examples = extractExamples(media.examples);
    if (!properties || !examples) return null;
    if (media.encoding !== undefined && !record(media.encoding)) return null;
    result.set(mediaType, { properties, examples });
  }
  return result;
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
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      let media: Operation['media'] = new Map();
      if (operation.requestBody !== undefined) {
        const extracted = extractMedia(operation.requestBody);
        if (!extracted) return null;
        media = extracted;
      }
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

/** Compares unchanged named request example strings against tighter direct property lengths. */
export function compareOpenApiRequestExampleLengths(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) {
    return {
      validatorVersion: OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [mediaType, oldMedia] of oldOperation.media) {
      const newMedia = current.media.get(mediaType);
      if (!newMedia) continue;
      for (const [exampleName, oldExample] of oldMedia.examples) {
        const newExample = newMedia.examples.get(exampleName);
        if (!newExample) continue;
        for (const [property, oldValue] of oldExample) {
          const newValue = newExample.get(property);
          if (newValue === undefined || newValue !== oldValue) continue;
          const oldSchema = oldMedia.properties.get(property);
          const newSchema = newMedia.properties.get(property);
          if (!oldSchema || !newSchema) continue;
          const valueLength = [...oldValue].length;
          const metOldMinimum = valueLength >= oldSchema.minLength;
          const metOldMaximum = oldSchema.maxLength === null || valueLength <= oldSchema.maxLength;
          if (!metOldMinimum || !metOldMaximum) continue;
          if (valueLength < newSchema.minLength) {
            diagnostics.push({
              code: 'invalid-request-example-string-length',
              path: current.path,
              method: current.method,
              mediaType,
              exampleName,
              property,
              limit: 'minLength',
              valueLength,
              constraint: newSchema.minLength,
              evidenceLevel: 'static_tool',
            });
          }
          if (newSchema.maxLength !== null && valueLength > newSchema.maxLength) {
            diagnostics.push({
              code: 'invalid-request-example-string-length',
              path: current.path,
              method: current.method,
              mediaType,
              exampleName,
              property,
              limit: 'maxLength',
              valueLength,
              constraint: newSchema.maxLength,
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
      compareStrings(a.mediaType, b.mediaType) ||
      compareStrings(a.exampleName, b.exampleName) ||
      compareStrings(a.property, b.property) ||
      compareStrings(a.limit, b.limit)
    );
  });
  return {
    validatorVersion: OPENAPI_REQUEST_EXAMPLE_LENGTHS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
