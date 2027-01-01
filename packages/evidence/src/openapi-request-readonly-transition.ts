/** Detects retained JSON request properties newly declared readOnly in inline schemas. */
export const OPENAPI_REQUEST_READONLY_TRANSITION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Property = { readOnly: boolean; required: boolean };
type Operation = { path: string; method: Method; properties: Map<string, Property> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-readonly-request-property' | 'request-property-became-readonly';
      path: string;
      method: Method;
      property: string;
      previouslyRequired: boolean;
      evidenceLevel: 'static_tool';
    };

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse even ignored data using the same limits as openapi-request-properties.ts.
function bound(value: unknown): void {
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

function schemaProperties(schema: unknown): Map<string, Property> | null | undefined {
  if (!record(schema) || !only(schema, ['type', 'properties', 'required'])) return undefined;
  if (schema.type !== 'object' || (schema.properties !== undefined && !record(schema.properties)))
    return undefined;
  if (schema.required !== undefined && !Array.isArray(schema.required)) return undefined;
  const required = new Set<string>();
  for (const name of (schema.required ?? []) as unknown[]) {
    if (typeof name !== 'string' || required.has(name)) return undefined;
    required.add(name);
  }
  const properties = new Map<string, Property>();
  for (const name of Object.keys(schema.properties ?? {}).sort()) {
    const value = schema.properties![name];
    if (!record(value)) return undefined;
    if (
      Object.hasOwn(value, '$ref') ||
      ['allOf', 'anyOf', 'oneOf', 'not'].some((key) => Object.hasOwn(value, key))
    )
      return undefined;
    if (
      (value.readOnly !== undefined && typeof value.readOnly !== 'boolean') ||
      (value.writeOnly !== undefined && typeof value.writeOnly !== 'boolean') ||
      (value.readOnly === true && value.writeOnly === true)
    )
      return undefined;
    properties.set(name, {
      readOnly: value.readOnly === true,
      required: required.has(name),
    });
  }
  return properties;
}

function requestProperties(value: unknown): Map<string, Property> | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  return schemaProperties(media.schema);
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
      const properties = requestProperties(op.requestBody);
      if (properties === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, properties });
    }
  }
  return result;
}

/** Reports static schema changes only; it does not assert server payload rejection. */
export function compareOpenApiRequestReadonlyTransition(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_READONLY_TRANSITION_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_READONLY_TRANSITION_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || oldOperation.properties === null || current.properties === null) continue;
    for (const [property, next] of current.properties) {
      if (!next.readOnly) continue;
      const prior = oldOperation.properties.get(property);
      if (prior?.readOnly) continue;
      diagnostics.push({
        code: prior ? 'request-property-became-readonly' : 'new-readonly-request-property',
        path: current.path,
        method: current.method,
        property,
        previouslyRequired: prior?.required ?? false,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_READONLY_TRANSITION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
