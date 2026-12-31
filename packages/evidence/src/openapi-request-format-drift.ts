/** A narrow comparison of formats on retained inline OpenAPI 3.1 JSON request strings. */
export const OPENAPI_REQUEST_FORMAT_DRIFT_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Operation = { path: string; method: Method; properties: Map<string, string | null> | null };
type DriftCode =
  'new-request-string-format' | 'changed-request-string-format' | 'removed-request-string-format';
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: DriftCode;
      path: string;
      method: Method;
      property: string;
      beforeFormat: string | null;
      afterFormat: string | null;
      interpretation: 'annotation-drift';
      enforcement: 'consumer-dependent';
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

// Bound the entire caller supplied graph, including ignored response and extension data.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(current: unknown, depth: number): void {
    if (++count > 20000 || depth > 12) throw new Error('invalid or oversized input');
    if (typeof current === 'string') {
      if (current.length > 512) throw new Error('invalid or oversized input');
      return;
    }
    if (
      current === null ||
      typeof current === 'boolean' ||
      (typeof current === 'number' && Number.isFinite(current))
    )
      return;
    if ((!record(current) && !Array.isArray(current)) || active.has(current))
      throw new Error('invalid or oversized input');
    active.add(current);
    const keys = Object.keys(current);
    if (
      keys.length > 1000 ||
      (Array.isArray(current) && (current.length > 1000 || keys.length !== current.length))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > 512) throw new Error('invalid or oversized input');
      visit((current as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(current);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function stringProperties(schema: unknown): Map<string, string | null> | null | undefined {
  if (schema === undefined) return null;
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties', 'required']) ||
    schema.type !== 'object'
  )
    return undefined;
  if (schema.properties !== undefined && !record(schema.properties)) return undefined;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.some((name) => typeof name !== 'string'))
  )
    return undefined;
  const result = new Map<string, string | null>();
  const properties = (schema.properties as Record<string, unknown> | undefined) ?? {};
  for (const name of Object.keys(properties).sort()) {
    const property = properties[name];
    if (!record(property)) return undefined;
    if (
      ['$ref', '$dynamicRef', 'allOf', 'anyOf', 'oneOf', 'not'].some((key) =>
        Object.hasOwn(property, key),
      )
    )
      return undefined;
    const allowed = [
      'type',
      'format',
      'title',
      'description',
      'default',
      'examples',
      'deprecated',
      'readOnly',
      'writeOnly',
      'minLength',
      'maxLength',
      'pattern',
      'enum',
      'const',
      'nullable',
    ];
    if (!only(property, allowed)) return undefined;
    if (property.type !== 'string') continue;
    if (
      property.format !== undefined &&
      (typeof property.format !== 'string' || property.format.length === 0)
    )
      return undefined;
    const format: unknown = property.format;
    result.set(name, typeof format === 'string' ? format : null);
  }
  return result;
}

function requestProperties(value: unknown): Map<string, string | null> | null | undefined {
  if (value === undefined) return null;
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  return stringProperties(media.schema);
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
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

/** Compare declared format annotations only; consumers may enforce them differently. */
export function compareOpenApiRequestFormatDrift(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_FORMAT_DRIFT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_FORMAT_DRIFT_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || oldOperation.properties === null || current.properties === null) continue;
    for (const property of [...oldOperation.properties.keys()].sort()) {
      if (!current.properties.has(property)) continue;
      const previous = oldOperation.properties.get(property)!;
      const next = current.properties.get(property)!;
      if (previous === next) continue;
      const code: DriftCode =
        previous === null
          ? 'new-request-string-format'
          : next === null
            ? 'removed-request-string-format'
            : 'changed-request-string-format';
      diagnostics.push({
        code,
        path: current.path,
        method: current.method,
        property,
        beforeFormat: previous,
        afterFormat: next,
        interpretation: 'annotation-drift',
        enforcement: 'consumer-dependent',
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_FORMAT_DRIFT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
