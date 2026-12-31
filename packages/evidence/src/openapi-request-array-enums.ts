/** A narrow comparison of inline array item enums in OpenAPI 3.1 JSON request bodies. */
export const OPENAPI_REQUEST_ARRAY_ENUMS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ItemType = 'string' | 'integer';
type ArrayItems = { type: ItemType; values: readonly (string | number)[] | null };
type Operation = { path: string; method: Method; properties: Map<string, ArrayItems> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-request-array-enum';
      path: string;
      method: Method;
      property: string;
      itemType: ItemType;
      allowedValues: readonly (string | number)[];
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-request-array-enum-values';
      path: string;
      method: Method;
      property: string;
      itemType: ItemType;
      removedValues: readonly (string | number)[];
      evidenceLevel: 'static_tool';
    };

function compareValues(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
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
    if (++count > 20000 || depth > 14) throw new Error('invalid or oversized input');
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

function arrayItems(value: unknown): ArrayItems | undefined | null {
  if (!record(value)) return undefined;
  if (value.type !== 'array') return null;
  if (!only(value, ['type', 'items'])) return undefined;
  const items = value.items;
  if (!record(items) || !only(items, ['type', 'enum'])) return undefined;
  if (items.type !== 'string' && items.type !== 'integer') return undefined;
  if (items.enum === undefined) return { type: items.type, values: null };
  if (!Array.isArray(items.enum) || items.enum.length === 0 || items.enum.length > 256)
    return undefined;
  const seen = new Set<string | number>();
  for (const entry of items.enum) {
    if (
      (items.type === 'string' && typeof entry !== 'string') ||
      (items.type === 'integer' && (typeof entry !== 'number' || !Number.isSafeInteger(entry))) ||
      seen.has(entry)
    )
      return undefined;
    seen.add(entry);
  }
  return { type: items.type, values: [...seen].sort(compareValues) };
}

function requestProperties(value: unknown): Map<string, ArrayItems> | null | undefined {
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
  const schema = media.schema;
  if (
    !record(schema) ||
    !only(schema, ['type', 'properties', 'required']) ||
    schema.type !== 'object'
  )
    return undefined;
  if (schema.properties !== undefined && !record(schema.properties)) return undefined;
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return undefined;
    const names = new Set<string>();
    for (const name of schema.required) {
      if (typeof name !== 'string' || names.has(name)) return undefined;
      names.add(name);
    }
  }
  const properties = new Map<string, ArrayItems>();
  for (const name of Object.keys(
    (schema.properties as Record<string, unknown> | undefined) ?? {},
  ).sort()) {
    const parsed = arrayItems((schema.properties as Record<string, unknown>)[name]);
    if (parsed === undefined) return undefined;
    if (parsed) properties.set(name, parsed);
  }
  return properties;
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

/** Complete covers retained inline array properties with homogeneous string or integer items. */
export function compareOpenApiRequestArrayEnums(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_ARRAY_ENUMS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_ARRAY_ENUMS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.properties || !current.properties) continue;
    for (const [property, oldItems] of oldOperation.properties) {
      const newItems = current.properties.get(property);
      if (!newItems) continue;
      if (oldItems.type !== newItems.type)
        return {
          validatorVersion: OPENAPI_REQUEST_ARRAY_ENUMS_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      if (!oldItems.values && newItems.values) {
        diagnostics.push({
          code: 'new-request-array-enum',
          path: current.path,
          method: current.method,
          property,
          itemType: newItems.type,
          allowedValues: newItems.values,
          evidenceLevel: 'static_tool',
        });
      } else if (oldItems.values && newItems.values) {
        const retained = new Set(newItems.values);
        const removedValues = oldItems.values.filter((entry) => !retained.has(entry));
        if (removedValues.length)
          diagnostics.push({
            code: 'removed-request-array-enum-values',
            path: current.path,
            method: current.method,
            property,
            itemType: newItems.type,
            removedValues,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return { validatorVersion: OPENAPI_REQUEST_ARRAY_ENUMS_VERSION, status: 'complete', diagnostics };
}
