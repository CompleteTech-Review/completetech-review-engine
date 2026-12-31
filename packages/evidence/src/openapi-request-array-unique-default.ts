/** A narrow comparison of inline OpenAPI JSON request array defaults and uniqueness. */
export const OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ArrayDefault = { values: readonly (string | number | boolean)[]; uniqueItems: boolean };
type Operation = { path: string; method: Method; properties: Map<string, ArrayDefault> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'duplicate-array-default-with-unique-items';
      path: string;
      method: Method;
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

function typedKey(value: string | number | boolean): string {
  return `${typeof value}:${JSON.stringify(value)}`;
}

function parseArray(value: unknown): ArrayDefault | null | false {
  if (!record(value)) return false;
  if (
    Object.hasOwn(value, '$ref') ||
    Object.hasOwn(value, 'oneOf') ||
    Object.hasOwn(value, 'anyOf') ||
    Object.hasOwn(value, 'allOf')
  )
    return false;
  if (value.type !== 'array') {
    if (Object.hasOwn(value, 'default') || Object.hasOwn(value, 'uniqueItems')) return false;
    return null;
  }
  if (!only(value, ['type', 'items', 'default', 'uniqueItems', 'minItems', 'maxItems']))
    return false;
  if (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean') return false;
  if (
    (value.minItems !== undefined &&
      (!Number.isSafeInteger(value.minItems) || (value.minItems as number) < 0)) ||
    (value.maxItems !== undefined &&
      (!Number.isSafeInteger(value.maxItems) || (value.maxItems as number) < 0))
  )
    return false;
  if (
    value.minItems !== undefined &&
    value.maxItems !== undefined &&
    (value.minItems as number) > (value.maxItems as number)
  )
    return false;
  if (value.items !== undefined) {
    if (!record(value.items) || !only(value.items, ['type'])) return false;
    if (!['string', 'number', 'integer', 'boolean'].includes(String(value.items.type)))
      return false;
  }
  if (!Object.hasOwn(value, 'default')) return null;
  if (!Array.isArray(value.default) || value.default.length > 100) return false;
  if (
    (value.minItems !== undefined && value.default.length < (value.minItems as number)) ||
    (value.maxItems !== undefined && value.default.length > (value.maxItems as number))
  )
    return null;
  const itemsType = record(value.items) ? value.items.type : undefined;
  for (const item of value.default) {
    if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean')
      return false;
    if (typeof item === 'number' && !Number.isFinite(item)) return false;
    if (itemsType === 'string' && typeof item !== 'string') return false;
    if ((itemsType === 'number' || itemsType === 'integer') && typeof item !== 'number')
      return false;
    if (itemsType === 'integer' && !Number.isSafeInteger(item)) return false;
    if (itemsType === 'boolean' && typeof item !== 'boolean') return false;
  }
  return { values: value.default, uniqueItems: value.uniqueItems === true };
}

function objectProperties(value: unknown): Map<string, ArrayDefault> | null | false {
  if (!record(value)) return false;
  if (
    !only(value, ['type', 'properties', 'required', 'additionalProperties']) ||
    value.type !== 'object'
  )
    return false;
  if (!record(value.properties)) return null;
  const result = new Map<string, ArrayDefault>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const parsed = parseArray(value.properties[name]);
    if (parsed === false) return false;
    if (parsed) result.set(name, parsed);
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      let properties: Map<string, ArrayDefault> | null = null;
      if (op.requestBody !== undefined) {
        const body = op.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          !record(body.content)
        )
          return null;
        const seen = new Set<string>();
        let schema: unknown;
        for (const mediaType of Object.keys(body.content)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const canonical = mediaType.toLowerCase();
          if (seen.has(canonical)) return null;
          seen.add(canonical);
          const media = body.content[mediaType];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          if (canonical === 'application/json') schema = media.schema;
        }
        if (schema !== undefined) {
          const parsed = objectProperties(schema);
          if (parsed === false) return null;
          properties = parsed;
        }
      }
      result.set(JSON.stringify([path, method]), { path, method, properties });
    }
  }
  return result;
}

function sameDefault(
  a: readonly (string | number | boolean)[],
  b: readonly (string | number | boolean)[],
): boolean {
  return a.length === b.length && a.every((item, index) => typedKey(item) === typedKey(b[index]!));
}

/** Reports retained primitive array defaults made invalid by enabling uniqueItems. */
export function compareOpenApiRequestArrayUniqueDefaults(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  let work = 0;
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.properties || !current.properties) continue;
    for (const [property, oldArray] of oldOperation.properties) {
      if (++work > 20000)
        return {
          validatorVersion: OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      const next = current.properties.get(property);
      if (
        !next ||
        oldArray.uniqueItems ||
        !next.uniqueItems ||
        !sameDefault(oldArray.values, next.values)
      )
        continue;
      const seen = new Set<string>();
      if (oldArray.values.some((item) => seen.has(typedKey(item)) || !seen.add(typedKey(item)))) {
        diagnostics.push({
          code: 'duplicate-array-default-with-unique-items',
          path: current.path,
          method: current.method,
          property,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_ARRAY_UNIQUE_DEFAULT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
