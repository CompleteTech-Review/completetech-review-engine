/** Offline evidence for retained response examples made invalid by newly enabled uniqueItems. */
export const OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Example = Record<string, unknown>;
type Media = { properties: Map<string, boolean>; examples: Map<string, Example> };
type Operation = { path: string; method: Method; responses: Map<string, Media> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'duplicate-response-example-array-items';
      path: string;
      method: Method;
      status: string;
      mediaType: 'application/json';
      exampleName: string;
      property: string;
      firstIndex: number;
      duplicateIndex: number;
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
    if (++count > 20000 || depth > 16) throw new Error('bound');
    if (typeof v === 'string') {
      if (v.length > 512) throw new Error('bound');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v)) throw new Error('bound');
    active.add(v);
    const keys = Object.keys(v);
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length)))
      throw new Error('bound');
    for (const key of keys) {
      if (key.length > 512) throw new Error('bound');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function equal(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return typeof a === typeof b && Object.is(a, b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equal(v, b[i]))
    );
  }
  if (!record(a) || !record(b)) return false;
  const ak = Object.keys(a).sort(compareStrings);
  const bk = Object.keys(b).sort(compareStrings);
  return ak.length === bk.length && ak.every((key, i) => key === bk[i] && equal(a[key], b[key]));
}

function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function extractExamples(value: unknown): Map<string, Example> | null {
  const result = new Map<string, Example>();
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

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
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
      !only(item, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        !record(op.responses)
      )
        return null;
      const responses = new Map<string, Media>();
      for (const status of Object.keys(op.responses).sort(compareStrings)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
          return null;
        if (response.content === undefined) continue;
        if (!record(response.content)) return null;
        let json: Record<string, unknown> | undefined;
        for (const mediaType of Object.keys(response.content)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const entry = response.content[mediaType];
          if (!record(entry) || !only(entry, ['schema', 'example', 'examples', 'encoding']))
            return null;
          if (mediaType.toLowerCase() === 'application/json') json = entry;
        }
        if (!json) continue;
        const schema = json.schema;
        if (
          !record(schema) ||
          schema.type !== 'object' ||
          !record(schema.properties) ||
          !only(schema, ['type', 'properties', 'required', 'additionalProperties'])
        )
          return null;
        const properties = new Map<string, boolean>();
        for (const property of Object.keys(schema.properties).sort(compareStrings)) {
          const prop = schema.properties[property];
          if (!record(prop) || !only(prop, ['type', 'items', 'uniqueItems'])) return null;
          if (prop.type === 'array') {
            if (prop.uniqueItems !== undefined && typeof prop.uniqueItems !== 'boolean')
              return null;
            properties.set(property, prop.uniqueItems === true);
          }
        }
        const examples = extractExamples(json.examples);
        if (!examples) return null;
        responses.set(status, { properties, examples });
      }
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function duplicatePair(value: unknown[]): [number, number] | null {
  for (let second = 1; second < value.length; second++) {
    for (let first = 0; first < second; first++)
      if (equal(value[first], value[second])) return [first, second];
  }
  return null;
}

function inconclusive() {
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Matches named inline examples by operation, status and JSON media type; no parsing or I/O. */
export function compareOpenApiResponseExampleUnique(before: unknown, after: unknown) {
  try {
    bound(before);
    bound(after);
  } catch {
    return inconclusive();
  }
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldMedia] of oldOperation.responses) {
      const media = current.responses.get(status);
      if (!media) continue;
      for (const [name, oldExample] of oldMedia.examples) {
        const example = media.examples.get(name);
        if (!example || !equal(oldExample, example)) continue;
        for (const [property, wasUnique] of oldMedia.properties) {
          if (wasUnique || !media.properties.get(property) || !Array.isArray(example[property]))
            continue;
          const pair = duplicatePair(example[property] as unknown[]);
          if (!pair) continue;
          diagnostics.push({
            code: 'duplicate-response-example-array-items',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType: 'application/json',
            exampleName: name,
            property,
            firstIndex: pair[0],
            duplicateIndex: pair[1],
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_EXAMPLE_UNIQUE_VERSION,
    status: 'complete' as const,
    diagnostics,
  };
}
