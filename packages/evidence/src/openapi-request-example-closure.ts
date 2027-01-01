/** Offline comparison of top-level keys in retained inline JSON request examples. */
export const OPENAPI_REQUEST_EXAMPLE_CLOSURE_VERSION = '1.0.0';

const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'] as const;
type Method = (typeof methods)[number];
type Rejections = Map<string, Set<string>>;
type Operation = { path: string; method: Method; media: Map<string, Rejections> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'rejected-request-example-property';
      path: string;
      method: Method;
      mediaType: string;
      exampleName: string;
      property: string;
      evidenceLevel: 'static_tool';
    };

function record(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Bound the whole decoded graph, including ignored payloads, before reading either document.
function bound(value: unknown): void {
  const active = new Set<object>();
  let count = 0;
  function invalid(): never {
    throw new Error('invalid or oversized input');
  }
  function visit(item: unknown, depth: number): void {
    if (++count > 20000 || depth > 16) invalid();
    if (typeof item === 'string') {
      if (item.length > 512) invalid();
      return;
    }
    if (item === null || typeof item === 'boolean' || Number.isFinite(item)) return;
    if ((!record(item) && !Array.isArray(item)) || active.has(item)) invalid();
    active.add(item);
    const keys = Reflect.ownKeys(item);
    if (Array.isArray(item)) {
      if (item.length > 1000 || keys.length !== item.length + 1) invalid();
      keys.pop(); // Dense JSON arrays have only indexed elements followed by length.
    }
    if (keys.length > 1000) invalid();
    for (const [index, key] of keys.entries()) {
      if (typeof key !== 'string' || key.length > 512) invalid();
      if (Array.isArray(item) && key !== String(index)) invalid();
      const descriptor = Object.getOwnPropertyDescriptor(item, key);
      if (!descriptor?.enumerable || !('value' in descriptor)) invalid();
      visit(descriptor.value, depth + 1);
    }
    active.delete(item);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function simpleProperty(value: unknown): boolean {
  return (
    record(value) &&
    only(value, [
      'type',
      'title',
      'description',
      'format',
      'nullable',
      'enum',
      'default',
      'example',
      'examples',
      'minLength',
      'maxLength',
      'pattern',
      'minimum',
      'maximum',
      'readOnly',
      'writeOnly',
      'deprecated',
    ])
  );
}

function extractRejections(schema: unknown, examples: unknown): Rejections | null {
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties', 'required', 'additionalProperties']) ||
    schema.type !== 'object' ||
    (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
  )
    return null;
  const properties = schema.properties === undefined ? {} : schema.properties;
  if (!record(properties) || !Object.values(properties).every(simpleProperty)) return null;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      !schema.required.every((name) => typeof name === 'string') ||
      new Set(schema.required).size !== schema.required.length)
  )
    return null;

  const result: Rejections = new Map();
  if (examples === undefined) return result;
  if (!record(examples)) return null;
  for (const name of Object.keys(examples).sort()) {
    const entry = examples[name];
    if (
      !record(entry) ||
      !only(entry, ['summary', 'description', 'value', 'externalValue']) ||
      (entry.summary !== undefined && typeof entry.summary !== 'string') ||
      (entry.description !== undefined && typeof entry.description !== 'string') ||
      (entry.externalValue !== undefined &&
        (typeof entry.externalValue !== 'string' || entry.value !== undefined))
    )
      return null;
    if (entry.value === undefined) continue;
    if (!record(entry.value)) return null;

    // Keep an empty set for a valid example so it remains distinct from a missing one.
    const rejected = new Set<string>();
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(entry.value).sort()) {
        if (!Object.hasOwn(properties, key)) rejected.add(key);
      }
    }
    result.set(name, rejected);
  }
  return result;
}

function extractMedia(body: unknown): Map<string, Rejections> | null {
  const result = new Map<string, Rejections>();
  if (body === undefined) return result;
  if (
    !record(body) ||
    !only(body, ['description', 'required', 'content']) ||
    (body.description !== undefined && typeof body.description !== 'string') ||
    (body.required !== undefined && typeof body.required !== 'boolean') ||
    !record(body.content)
  )
    return null;
  const seen = new Set<string>();
  for (const [key, media] of Object.entries(body.content)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const mediaType = key.toLowerCase();
    if (seen.has(mediaType)) return null;
    seen.add(mediaType);
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.encoding !== undefined && !record(media.encoding)) ||
      (media.example !== undefined && media.examples !== undefined)
    )
      return null;
    if (mediaType !== 'application/json' && !mediaType.endsWith('+json')) continue;
    if (media.schema === undefined && media.examples === undefined) continue;
    const rejections = extractRejections(media.schema, media.examples);
    if (!rejections) return null;
    result.set(mediaType, rejections);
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
  for (const path of Object.keys(value.paths).sort()) {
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const media = extractMedia(op.requestBody);
      if (!media) return null;
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

/** Compare only newly rejected keys, independently for each retained named example. */
export function compareOpenApiRequestExampleClosure(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_EXAMPLE_CLOSURE_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const previous = extract(before);
  const current = extract(after);
  const validatorVersion = OPENAPI_REQUEST_EXAMPLE_CLOSURE_VERSION;
  if (!previous || !current)
    return { validatorVersion, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };

  const diagnostics: Diagnostic[] = [];
  for (const [key, { path, method, media }] of current) {
    const prior = previous.get(key);
    if (!prior) continue;
    for (const mediaType of [...media.keys()].sort()) {
      const oldExamples = prior.media.get(mediaType);
      if (!oldExamples) continue;
      for (const [exampleName, rejected] of media.get(mediaType)!) {
        const oldRejected = oldExamples.get(exampleName);
        if (!oldRejected) continue;
        for (const property of rejected) {
          if (oldRejected.has(property)) continue;
          diagnostics.push({
            code: 'rejected-request-example-property',
            path,
            method,
            mediaType,
            exampleName,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return { validatorVersion, status: 'complete', diagnostics };
}
