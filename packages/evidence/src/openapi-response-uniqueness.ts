/** A narrow comparison of uniqueItems on top-level JSON response array properties. */
export const OPENAPI_RESPONSE_UNIQUENESS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Property = boolean | 'other' | null;
type Properties = Map<string, Property>;
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, Properties | null | undefined>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-response-array-uniqueness';
      path: string;
      method: Method;
      status: string;
      property: string;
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

function boundInput(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw new Error('invalid or oversized input');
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

function extractProperty(value: unknown): Property {
  if (!record(value)) return null;
  if (value.$ref !== undefined) return null;
  if (value.type !== 'array') {
    return Object.hasOwn(value, 'uniqueItems') ? null : 'other';
  }
  if (!only(value, ['type', 'items', 'uniqueItems'])) return null;
  if (Object.hasOwn(value, 'uniqueItems') && typeof value.uniqueItems !== 'boolean') return null;
  return value.uniqueItems === true;
}

function extractProperties(schema: unknown): Properties | null {
  if (!record(schema) || !only(schema, ['type', 'properties', 'required', 'additionalProperties']))
    return null;
  if (schema.type !== 'object' || !record(schema.properties)) return null;
  const result: Properties = new Map();
  for (const name of Object.keys(schema.properties).sort(compareStrings)) {
    result.set(name, extractProperty(schema.properties[name]));
  }
  return result;
}

function extractContent(value: unknown): Properties | null | undefined {
  if (value === undefined) return undefined;
  if (!record(value)) return null;
  let jsonSchema: unknown;
  let foundJson = false;
  const seen = new Set<string>();
  for (const mediaType of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
    const canonical = mediaType.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = value[mediaType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (canonical === 'application/json') {
      foundJson = true;
      jsonSchema = media.schema;
    }
  }
  return foundJson ? extractProperties(jsonSchema) : undefined;
}

function extractResponses(value: unknown): Map<string, Properties | null | undefined> | null {
  if (!record(value)) return null;
  const result: Map<string, Properties | null | undefined> = new Map();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    const content = extractContent(response.content);
    result.set(status, status.startsWith('2') ? content : undefined);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result: Map<string, OperationResponses> = new Map();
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
      const operation = item[method];
      if (!record(operation) || !only(operation, ['parameters', 'operationId', 'responses']))
        return null;
      const responses = extractResponses(operation.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_UNIQUENESS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_UNIQUENESS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares uniqueItems guarantees on retained JSON properties in retained 2xx responses. */
export function compareOpenApiResponseUniqueness(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_UNIQUENESS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  boundInput(before);
  boundInput(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    for (const [status, oldProperties] of oldOperation.responses) {
      const currentProperties = currentOperation.responses.get(status);
      if (oldProperties === undefined || currentProperties === undefined) continue;
      if (oldProperties === null || currentProperties === null) return inconclusive();
      for (const [property, oldUnique] of oldProperties) {
        if (!currentProperties.has(property)) continue;
        const currentUnique = currentProperties.get(property);
        if (oldUnique === null || currentUnique === null || currentUnique === undefined)
          return inconclusive();
        if (oldUnique === 'other' && currentUnique === 'other') continue;
        if (oldUnique === 'other' || currentUnique === 'other') return inconclusive();
        if (oldUnique && !currentUnique) {
          diagnostics.push({
            code: 'lost-response-array-uniqueness',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            property,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_UNIQUENESS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
