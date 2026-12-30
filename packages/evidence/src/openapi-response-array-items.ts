/** A narrow comparison of primitive items in retained OpenAPI JSON response arrays. */
export const OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Primitive = 'string' | 'integer' | 'number' | 'boolean';
type Item = {
  type: Primitive;
  nullable: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  enum?: readonly (string | number | boolean | null)[];
  constant?: string | number | boolean | null;
};
type MediaItems = Map<string, Item>;
type Responses = Map<string, Map<string, Item>>;
type Operation = { path: string; method: Method; responses: Responses };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'expanded-response-array-item-type';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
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

function primitive(value: unknown, dialect: string): Item | null {
  if (
    !record(value) ||
    '$ref' in value ||
    'allOf' in value ||
    'oneOf' in value ||
    'anyOf' in value ||
    'not' in value
  )
    return null;
  if (!['string', 'integer', 'number', 'boolean'].includes(String(value.type))) return null;
  const allowed = ['type', 'enum', 'const'];
  if (value.type === 'string') allowed.push('minLength', 'maxLength', 'pattern', 'format');
  if (value.type === 'number' || value.type === 'integer')
    allowed.push('minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf');
  if (dialect.startsWith('3.0.')) allowed.push('nullable');
  if (!only(value, allowed)) return null;
  if (
    value.nullable !== undefined &&
    (dialect.startsWith('3.1.') || typeof value.nullable !== 'boolean')
  )
    return null;
  if (
    value.pattern !== undefined ||
    value.format !== undefined ||
    value.multipleOf !== undefined ||
    value.exclusiveMinimum !== undefined ||
    value.exclusiveMaximum !== undefined
  )
    return null;
  const item: Item = {
    type: value.type as Primitive,
    nullable: value.nullable === true,
  };
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength'] as const) {
    if (value[key] !== undefined) {
      if (
        typeof value[key] !== 'number' ||
        !Number.isFinite(value[key]) ||
        ((key === 'minLength' || key === 'maxLength') &&
          (!Number.isInteger(value[key]) || value[key] < 0))
      )
        return null;
      item[key] = value[key];
    }
  }
  if (item.minimum !== undefined && item.maximum !== undefined && item.minimum > item.maximum)
    return null;
  if (
    item.minLength !== undefined &&
    item.maxLength !== undefined &&
    item.minLength > item.maxLength
  )
    return null;
  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || value.enum.length === 0 || !value.enum.every(isJsonPrimitive))
      return null;
    item.enum = value.enum as NonNullable<Item['enum']>;
  }
  if (value.const !== undefined) {
    if (!isJsonPrimitive(value.const)) return null;
    item.constant = value.const;
  }
  if (
    item.enum &&
    item.constant !== undefined &&
    !item.enum.some((entry) => Object.is(entry, item.constant))
  )
    return null;
  return item;
}

function isJsonPrimitive(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function responseSchema(schema: unknown, dialect: string): MediaItems | null {
  if (
    !record(schema) ||
    schema.type !== 'array' ||
    !only(schema, ['type', 'items', 'minItems', 'maxItems', 'uniqueItems'])
  )
    return null;
  if (
    schema.minItems !== undefined &&
    (!Number.isInteger(schema.minItems) || (schema.minItems as number) < 0)
  )
    return null;
  if (
    schema.maxItems !== undefined &&
    (!Number.isInteger(schema.maxItems) || (schema.maxItems as number) < 0)
  )
    return null;
  if (schema.uniqueItems !== undefined && typeof schema.uniqueItems !== 'boolean') return null;
  const item = primitive(schema.items, dialect);
  return item ? new Map([['items', item]]) : null;
}

function responseContent(value: unknown, dialect: string): Map<string, Item> | null {
  const result = new Map<string, Item>();
  if (value === undefined) return result;
  if (!record(value)) return null;
  const seen = new Set<string>();
  for (const raw of Object.keys(value).sort(compareStrings)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(raw)) return null;
    const mediaType = raw.toLowerCase();
    if (seen.has(mediaType)) return null;
    seen.add(mediaType);
    const media = value[raw];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (mediaType !== 'application/json') continue;
    const items = responseSchema(media.schema, dialect);
    if (!items) return null;
    result.set(mediaType, items.get('items')!);
  }
  return result;
}

function extractResponses(value: unknown, dialect: string): Responses | null {
  if (!record(value)) return null;
  const result: Responses = new Map();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    const content = responseContent(response.content, dialect);
    if (!content) return null;
    if (status.startsWith('2')) result.set(status, content);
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
    const pathItem = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(pathItem) ||
      !only(pathItem, ['parameters', ...methods]) ||
      (pathItem.parameters !== undefined && !Array.isArray(pathItem.parameters))
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(pathItem, method)) continue;
      const operation = pathItem[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined && typeof operation.operationId !== 'string')
      )
        return null;
      const responses = extractResponses(operation.responses, value.openapi);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function expanded(before: Item, after: Item): boolean {
  if (!(before.type === after.type || (before.type === 'integer' && after.type === 'number')))
    return false;
  if (before.type === 'integer' && after.type === 'number') return true;
  if (!before.nullable && after.nullable) return true;
  if (before.enum) {
    if (!after.enum) return true;
    if (after.enum.some((value) => !before.enum!.some((old) => Object.is(old, value)))) return true;
  }
  if (before.constant !== undefined && after.constant === undefined && !after.enum) return true;
  for (const key of ['minimum', 'minLength'] as const)
    if (before[key] !== undefined && (after[key] === undefined || after[key]! < before[key]!))
      return true;
  for (const key of ['maximum', 'maxLength'] as const)
    if (before[key] !== undefined && (after[key] === undefined || after[key]! > before[key]!))
      return true;
  return false;
}

function inconclusive() {
  return {
    validatorVersion:
      OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION as typeof OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Reports widening of primitive items on retained JSON response arrays. */
export function compareOpenApiResponseArrayItems(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION;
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
    for (const [status, oldMedia] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const newMedia = current.responses.get(status);
      if (!newMedia) continue;
      for (const [mediaType, oldItem] of [...oldMedia].sort(([a], [b]) => compareStrings(a, b))) {
        const newItem = newMedia.get(mediaType);
        if (newItem && expanded(oldItem, newItem))
          diagnostics.push({
            code: 'expanded-response-array-item-type',
            path: current.path,
            method: current.method,
            status,
            mediaType,
            beforeType: oldItem.type,
            afterType: newItem.type,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_ARRAY_ITEMS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
