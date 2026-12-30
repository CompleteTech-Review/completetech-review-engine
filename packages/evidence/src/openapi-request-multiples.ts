/** Bounded offline comparison of inline OpenAPI integer request multipleOf constraints. */
export const OPENAPI_REQUEST_MULTIPLES_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type IntegerProperty = { multipleOf: number };
type Property = IntegerProperty | null;
type Operation = {
  path: string;
  method: Method;
  properties: Map<string, Property> | null;
  operationId?: string;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'tightened-request-multiple-of';
      path: string;
      method: Method;
      property: string;
      beforeMultipleOf: number;
      afterMultipleOf: number;
      witness: number;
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

function boundInput(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): boolean {
    if (++count > 20_000 || depth > 12) return false;
    if (typeof v === 'string') return v.length <= 512;
    if (v === null || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if ((!record(v) && !Array.isArray(v)) || active.has(v)) return false;
    active.add(v);
    const keys = Reflect.ownKeys(v);
    const array = Array.isArray(v);
    if (
      keys.length > 1000 + (array ? 1 : 0) ||
      (array && (v.length > 1000 || keys.length !== v.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > 512) return false;
      const descriptor = Object.getOwnPropertyDescriptor(v, key);
      if (
        !descriptor?.enumerable ||
        !('value' in descriptor) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(v);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}

function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function property(value: unknown): Property | undefined {
  if (!record(value)) return undefined;
  if (value.type !== 'integer') {
    if (value.type === 'number') {
      return only(value, ['type', 'multipleOf']) ? null : undefined;
    }
    if (value.type === 'string' || value.type === 'boolean') {
      return only(value, ['type']) ? null : undefined;
    }
    return undefined;
  }
  if (!only(value, ['type', 'multipleOf'])) return undefined;
  if (value.multipleOf === undefined) return { multipleOf: 1 };
  if (
    typeof value.multipleOf !== 'number' ||
    !Number.isSafeInteger(value.multipleOf) ||
    value.multipleOf < 1
  )
    return undefined;
  return { multipleOf: value.multipleOf };
}

function requestProperties(value: unknown): Map<string, Property> | null | undefined {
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
  if (
    !record(media) ||
    !only(media, ['schema']) ||
    !record(media.schema) ||
    !only(media.schema, ['type', 'properties', 'required']) ||
    media.schema.type !== 'object'
  )
    return undefined;
  const schema = media.schema;
  if (schema.properties !== undefined && !record(schema.properties)) return undefined;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.some((name) => typeof name !== 'string'))
  )
    return undefined;
  const properties = new Map<string, Property>();
  for (const name of Object.keys(
    (schema.properties as Record<string, unknown> | undefined) ?? {},
  ).sort()) {
    const parsed = property((schema.properties as Record<string, unknown>)[name]);
    if (parsed === undefined) return undefined;
    properties.set(name, parsed);
  }
  return properties;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths) ||
    (value.info !== undefined && !record(value.info))
  )
    return null;
  const result = new Map<string, Operation>();
  const operationIds = new Set<string>();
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
      if (typeof op.operationId === 'string') {
        if (operationIds.has(op.operationId)) return null;
        operationIds.add(op.operationId);
      }
      const properties = requestProperties(op.requestBody);
      if (properties === undefined) return null;
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        properties,
        ...(typeof op.operationId === 'string' ? { operationId: op.operationId } : {}),
      });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_MULTIPLES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_MULTIPLES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares retained unconstrained integer properties in matching OpenAPI JSON request bodies. */
export function compareOpenApiRequestMultiples(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_MULTIPLES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  if (!boundInput(before) || !boundInput(after)) return inconclusive();
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.properties || !current.properties) continue;
    for (const [name, oldProperty] of oldOperation.properties) {
      const next = current.properties.get(name);
      if (!oldProperty || !next) continue;
      if (oldProperty.multipleOf % next.multipleOf !== 0) {
        diagnostics.push({
          code: 'tightened-request-multiple-of',
          path: oldOperation.path,
          method: oldOperation.method,
          property: name,
          beforeMultipleOf: oldProperty.multipleOf,
          afterMultipleOf: next.multipleOf,
          witness: oldProperty.multipleOf,
          evidenceLevel: 'static_tool',
        });
        if (diagnostics.length > 1000) return inconclusive();
      }
    }
  }
  return { validatorVersion: OPENAPI_REQUEST_MULTIPLES_VERSION, status: 'complete', diagnostics };
}
