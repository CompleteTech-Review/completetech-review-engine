/** A narrow comparison of inline application/json response property types. */
export const OPENAPI_RESPONSE_TYPES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Primitive = 'string' | 'integer' | 'number' | 'boolean';
type Operation = { path: string; method: Method; responses: Map<string, Map<string, Primitive>> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-response-property-type';
      path: string;
      method: Method;
      status: string;
      property: string;
      beforeType: Primitive;
      afterType: Primitive;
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

function primitiveType(value: unknown): Primitive | null {
  if (
    !record(value) ||
    '$ref' in value ||
    'allOf' in value ||
    'oneOf' in value ||
    'anyOf' in value ||
    'not' in value
  )
    return null;
  if (
    typeof value.type !== 'string' ||
    !['string', 'integer', 'number', 'boolean'].includes(value.type)
  )
    return null;
  return value.type as Primitive;
}

function objectProperties(value: unknown): Map<string, Primitive> | null {
  if (
    !record(value) ||
    '$ref' in value ||
    'allOf' in value ||
    'oneOf' in value ||
    'anyOf' in value ||
    'not' in value ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const properties = new Map<string, Primitive>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const type = primitiveType(value.properties[name]);
    if (!type) return null;
    properties.set(name, type);
  }
  return properties;
}

function responseTypes(value: unknown): Map<string, Map<string, Primitive>> | null {
  if (!record(value)) return null;
  const responses = new Map<string, Map<string, Primitive>>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    if (response.content === undefined) continue;
    if (!record(response.content)) return null;
    const jsonKeys = Object.keys(response.content).filter(
      (key) => key.toLowerCase() === 'application/json',
    );
    if (jsonKeys.length > 1) return null;
    if (jsonKeys.length === 0) continue;
    const media = response.content[jsonKeys[0]!];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    const properties = objectProperties(media.schema);
    if (!properties) return null;
    responses.set(status, properties);
  }
  return responses;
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined && typeof op.operationId !== 'string')
      )
        return null;
      const responses = responseTypes(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_TYPES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_TYPES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports primitive type changes on retained properties of exact JSON responses. */
export function compareOpenApiResponseTypes(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_TYPES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldProperties] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentProperties = current.responses.get(status);
      if (!currentProperties) continue;
      for (const [property, beforeType] of [...oldProperties].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const afterType = currentProperties.get(property);
        if (afterType && afterType !== beforeType)
          diagnostics.push({
            code: 'changed-response-property-type',
            path: current.path,
            method: current.method,
            status,
            property,
            beforeType,
            afterType,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return { validatorVersion: OPENAPI_RESPONSE_TYPES_VERSION, status: 'complete', diagnostics };
}
