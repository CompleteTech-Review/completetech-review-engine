/** Static comparison of inline array length bounds in JSON response schemas. */
export const OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bounds = { min: number; max: number | null };
type OperationArrays = { path: string; method: Method; arrays: Map<string, Map<string, Bounds>> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'response-array-length-expanded';
      path: string;
      method: Method;
      status: string;
      property: string;
      before: { minItems: number; maxItems: number | null };
      after: { minItems: number; maxItems: number | null };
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

const schemaKeys = [
  'type',
  'title',
  'description',
  'format',
  'default',
  'enum',
  'const',
  'nullable',
  'readOnly',
  'writeOnly',
  'deprecated',
  'example',
  'properties',
  'required',
  'items',
  'minItems',
  'maxItems',
  'additionalProperties',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'minProperties',
  'maxProperties',
  'multipleOf',
] as const;

function arrayBounds(value: Record<string, unknown>): Bounds | null {
  const min = value.minItems === undefined ? 0 : value.minItems;
  const max = value.maxItems === undefined ? null : value.maxItems;
  if (!Number.isSafeInteger(min) || (min as number) < 0) return null;
  if (Object.hasOwn(value, 'maxItems') && (!Number.isSafeInteger(max) || (max as number) < 0))
    return null;
  if (max !== null && (min as number) > (max as number)) return null;
  return { min: min as number, max: max as number | null };
}

function collectSchema(
  value: unknown,
  propertyPath: string,
  found: Map<string, Bounds>,
  depth: number,
): boolean {
  if (!record(value) || depth > 10 || !only(value, schemaKeys)) return false;
  if (value.type !== undefined && typeof value.type !== 'string') return false;
  if (value.properties !== undefined && !record(value.properties)) return false;
  if (
    value.required !== undefined &&
    (!Array.isArray(value.required) || value.required.some((x) => typeof x !== 'string'))
  )
    return false;
  if (value.type === 'array') {
    const bounds = arrayBounds(value);
    if (
      !bounds ||
      (value.items !== undefined && !collectSchema(value.items, propertyPath, new Map(), depth + 1))
    )
      return false;
    if (propertyPath) found.set(propertyPath, bounds);
  } else if (value.minItems !== undefined || value.maxItems !== undefined) {
    return false;
  }
  if (
    value.type !== undefined &&
    !['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(value.type)
  )
    return false;
  if (value.items !== undefined && value.type !== 'array') return false;
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
    return false;
  if (value.properties !== undefined) {
    for (const name of Object.keys(value.properties).sort()) {
      if (!/^[^.[\]]+$/.test(name)) return false;
      if (
        !collectSchema(
          value.properties[name],
          propertyPath ? `${propertyPath}.${name}` : name,
          found,
          depth + 1,
        )
      )
        return false;
    }
  }
  return true;
}

function extractResponses(value: unknown): Map<string, Map<string, Bounds>> | null {
  if (!record(value)) return null;
  const result = new Map<string, Map<string, Bounds>>();
  for (const status of Object.keys(value).sort()) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    )
      return null;
    if (!status.startsWith('2')) continue;
    if (response.content === undefined) {
      result.set(status, new Map());
      continue;
    }
    if (!record(response.content)) return null;
    const arrays = new Map<string, Bounds>();
    for (const mediaType of Object.keys(response.content).sort()) {
      if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
      const media = response.content[mediaType];
      if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
        return null;
      if (media.schema !== undefined) {
        const mediaArrays = new Map<string, Bounds>();
        if (!collectSchema(media.schema, '', mediaArrays, 0)) return null;
        for (const [property, limits] of mediaArrays) {
          const existing = arrays.get(property);
          if (existing && (existing.min !== limits.min || existing.max !== limits.max)) return null;
          arrays.set(property, limits);
        }
      }
    }
    result.set(status, arrays);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationArrays> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationArrays>();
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
        (op.requestBody !== undefined && !record(op.requestBody)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const arrays = extractResponses(op.responses);
      if (!arrays) return null;
      result.set(JSON.stringify([path, method]), { path, method, arrays });
    }
  }
  return result;
}

/** Reports only static evidence that explicit response array length limits became looser. */
export function compareOpenApiResponseArrayBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldArrays] of [...oldOperation.arrays].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const newArrays = current.arrays.get(status);
      if (!newArrays) continue;
      for (const [property, oldBounds] of [...oldArrays].sort(([a], [b]) => a.localeCompare(b))) {
        const next = newArrays.get(property);
        if (
          !next ||
          (next.min >= oldBounds.min &&
            (oldBounds.max === null || (next.max !== null && next.max <= oldBounds.max)))
        )
          continue;
        diagnostics.push({
          code: 'response-array-length-expanded',
          path: oldOperation.path,
          method: oldOperation.method,
          status,
          property,
          before: { minItems: oldBounds.min, maxItems: oldBounds.max },
          after: { minItems: next.min, maxItems: next.max },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_ARRAY_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
