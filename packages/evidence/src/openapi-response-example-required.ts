/** Offline presence check for retained named examples on inline JSON success responses. */
export const OPENAPI_RESPONSE_EXAMPLE_REQUIRED_VERSION = '1.0.0';
const maxDiagnostics = 200;
const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'] as const;
type Method = (typeof methods)[number];
type Fields = Record<string, unknown>;
type Coordinates = { path: string; method: Method; status: string; mediaType: 'application/json' };
type ResponseExamples = {
  coordinates: Coordinates;
  required: Set<string>;
  examples: Map<string, Fields>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | (Coordinates & {
      code: 'missing-required-response-example-property';
      exampleName: string;
      property: string;
      evidenceLevel: 'static_tool';
    });
type Result = {
  validatorVersion: typeof OPENAPI_RESPONSE_EXAMPLE_REQUIRED_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
  truncated?: true;
};

function record(value: unknown): value is Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function only(value: Fields, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function scalar(value: unknown): boolean {
  return value === null || ['string', 'boolean', 'number'].includes(typeof value);
}

// Check the entire decoded graph, including sections the comparator will ignore.
function bound(input: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(value: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) throw new Error('invalid or oversized input');
    if (scalar(value)) {
      if (
        (typeof value === 'string' && value.length > 512) ||
        (typeof value === 'number' && !Number.isFinite(value))
      ) {
        throw new Error('invalid or oversized input');
      }
      return;
    }
    if ((!record(value) && !Array.isArray(value)) || active.has(value))
      throw new Error('invalid or oversized input');
    active.add(value);
    const keys = Reflect.ownKeys(value);
    if (Array.isArray(value)) {
      // Dense arrays have exactly their indexed elements and the length property.
      if (value.length > 1000 || keys.length !== value.length + 1 || keys.pop() !== 'length')
        throw new Error('invalid or oversized input');
    }
    if (keys.length > 1000) throw new Error('invalid or oversized input');
    for (const [index, key] of keys.entries()) {
      if (
        typeof key !== 'string' ||
        key.length > 512 ||
        (Array.isArray(value) && key !== String(index))
      )
        throw new Error('invalid or oversized input');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value'))
        throw new Error('invalid or oversized input');
      visit(descriptor.value, depth + 1);
    }
    active.delete(value);
  }
  visit(input, 0);
}

function flatProperty(value: unknown): value is Fields {
  return (
    record(value) &&
    only(value, ['type', 'readOnly', 'writeOnly', 'nullable', 'enum', 'description', 'format']) &&
    (value.type === undefined ||
      (typeof value.type === 'string' &&
        ['string', 'integer', 'number', 'boolean', 'null'].includes(value.type))) &&
    (value.enum === undefined || (Array.isArray(value.enum) && value.enum.every(scalar))) &&
    (value.description === undefined || typeof value.description === 'string') &&
    (value.format === undefined || typeof value.format === 'string') &&
    (value.nullable === undefined || typeof value.nullable === 'boolean') &&
    (value.readOnly === undefined || typeof value.readOnly === 'boolean') &&
    (value.writeOnly === undefined || typeof value.writeOnly === 'boolean') &&
    !(value.readOnly && value.writeOnly)
  );
}

function responseRequirements(schema: unknown): Set<string> | null {
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties', 'required', 'additionalProperties']) ||
    schema.type !== 'object' ||
    !record(schema.properties) ||
    !Array.isArray(schema.required) ||
    (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
  )
    return null;

  const required = new Set<string>();
  for (const name of schema.required) {
    if (typeof name !== 'string' || required.has(name) || !Object.hasOwn(schema.properties, name))
      return null;
    required.add(name);
  }
  for (const [name, property] of Object.entries(schema.properties)) {
    if (!flatProperty(property)) return null;
    if (property.writeOnly === true) required.delete(name);
  }
  return new Set([...required].sort());
}

function inlineExamples(entries: unknown): Map<string, Fields> | null {
  const examples = new Map<string, Fields>();
  if (entries === undefined) return examples;
  if (!record(entries)) return null;
  for (const name of Object.keys(entries).sort()) {
    const entry = entries[name];
    if (!record(entry)) return null;
    if (Object.hasOwn(entry, '$ref') || Object.hasOwn(entry, 'externalValue')) continue;
    if (
      !only(entry, ['summary', 'description', 'value']) ||
      (entry.summary !== undefined && typeof entry.summary !== 'string') ||
      (entry.description !== undefined && typeof entry.description !== 'string')
    )
      return null;
    if (!Object.hasOwn(entry, 'value')) continue;
    if (!record(entry.value) || !Object.values(entry.value).every(scalar)) return null;
    examples.set(name, entry.value);
  }
  return examples;
}

// Undefined means no candidate. Null means the response is ambiguous or unsupported.
function jsonMedia(status: string, response: unknown): Fields | undefined | null {
  if (
    !/^[1-5][0-9]{2}$/.test(status) ||
    !record(response) ||
    !only(response, ['description', 'content', 'headers', 'links']) ||
    (response.description !== undefined && typeof response.description !== 'string') ||
    (response.headers !== undefined && !record(response.headers)) ||
    (response.links !== undefined && !record(response.links))
  )
    return null;
  if (!status.startsWith('2') || response.content === undefined) return undefined;
  if (!record(response.content)) return null;
  const seen = new Set<string>();
  let json: Fields | undefined;
  for (const [key, media] of Object.entries(response.content)) {
    const canonical = key.toLowerCase();
    if (
      !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key) ||
      seen.has(canonical) ||
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    )
      return null;
    seen.add(canonical);
    if (canonical === 'application/json') json = media;
  }
  return json;
}

function extract(document: unknown): Map<string, ResponseExamples> | null {
  if (
    !record(document) ||
    !only(document, ['openapi', 'info', 'paths']) ||
    (document.info !== undefined && !record(document.info)) ||
    typeof document.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(document.openapi) ||
    !record(document.paths)
  )
    return null;

  const result = new Map<string, ResponseExamples>();
  for (const path of Object.keys(document.paths).sort()) {
    const item = document.paths[path];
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
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128)) ||
        !record(operation.responses)
      )
        return null;
      for (const status of Object.keys(operation.responses).sort()) {
        const media = jsonMedia(status, operation.responses[status]);
        if (media === null) return null;
        if (media === undefined) continue;
        const required = responseRequirements(media.schema);
        const examples = inlineExamples(media.examples);
        if (!required || !examples) return null;
        const coordinates: Coordinates = { path, method, status, mediaType: 'application/json' };
        result.set(JSON.stringify(coordinates), { coordinates, required, examples });
      }
    }
  }
  return result;
}

/** Compare each omission against the requirements and example from its own revision. */
export function compareOpenApiResponseExampleRequired(before: unknown, after: unknown): Result {
  bound(before);
  bound(after);
  const validatorVersion = OPENAPI_RESPONSE_EXAMPLE_REQUIRED_VERSION;
  const previous = extract(before);
  const current = extract(after);
  if (!previous || !current)
    return { validatorVersion, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

  const diagnostics: Diagnostic[] = [];
  for (const [key, response] of current) {
    const old = previous.get(key);
    if (!old) continue;
    for (const [exampleName, value] of response.examples) {
      const priorValue = old.examples.get(exampleName);
      if (!priorValue) continue;
      for (const property of response.required) {
        if (Object.hasOwn(value, property)) continue;
        if (old.required.has(property) && !Object.hasOwn(priorValue, property)) continue;
        if (diagnostics.length === maxDiagnostics)
          return { validatorVersion, status: 'complete', diagnostics, truncated: true };
        diagnostics.push({
          code: 'missing-required-response-example-property',
          ...response.coordinates,
          exampleName,
          property,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return { validatorVersion, status: 'complete', diagnostics };
}
