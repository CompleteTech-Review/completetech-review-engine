/** A narrow comparison of explicit response string bounds in decoded OpenAPI documents. */
export const OPENAPI_RESPONSE_STRING_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Bounds = { minLength?: number; maxLength?: number };
type OperationResponses = {
  path: string;
  method: Method;
  success: Map<string, Map<string, Map<string, Bounds>>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'weakened-response-string-bounds';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      property: string;
      weakened: readonly ('minLength' | 'maxLength')[];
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

// Traverse ignored content too, bounding work and refusing non-JSON graphs.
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

function extractSchema(value: unknown): Map<string, Bounds> | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'minLength', 'maxLength', 'description'])
  )
    return null;
  if (value.description !== undefined && typeof value.description !== 'string') return null;
  const type = value.type;
  if (
    type !== undefined &&
    type !== 'string' &&
    type !== 'object' &&
    type !== 'integer' &&
    type !== 'number' &&
    type !== 'boolean'
  )
    return null;
  const bounds: Bounds = {};
  for (const key of ['minLength', 'maxLength'] as const) {
    const n = value[key];
    if (n !== undefined) {
      if (type !== 'string' || !Number.isSafeInteger(n) || (n as number) < 0) return null;
      bounds[key] = n as number;
    }
  }
  const properties = value.properties;
  if (properties === undefined)
    return type === 'object' || type === undefined ? new Map() : new Map();
  if (type !== undefined && type !== 'object') return null;
  if (!record(properties)) return null;
  const result = new Map<string, Bounds>();
  for (const name of Object.keys(properties)) {
    const property = properties[name];
    if (!record(property) || !only(property, ['type', 'minLength', 'maxLength', 'description']))
      return null;
    if (property.description !== undefined && typeof property.description !== 'string') return null;
    if (
      property.type !== 'string' &&
      property.type !== 'integer' &&
      property.type !== 'number' &&
      property.type !== 'boolean'
    )
      return null;
    const propertyBounds: Bounds = {};
    for (const key of ['minLength', 'maxLength'] as const) {
      const n = property[key];
      if (n !== undefined) {
        if (property.type !== 'string' || !Number.isSafeInteger(n) || (n as number) < 0)
          return null;
        propertyBounds[key] = n as number;
      }
    }
    if (property.type === 'string') result.set(name, propertyBounds);
  }
  return result;
}

function extractMediaTypes(value: unknown): Map<string, Map<string, Bounds>> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const result = new Map<string, Map<string, Bounds>>();
  for (const key of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const canonical = key.toLowerCase();
    if (result.has(canonical)) return null;
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    )
      return null;
    const subtype = canonical.slice(canonical.indexOf('/') + 1);
    if (subtype === 'json' || subtype.endsWith('+json')) {
      const schema =
        media.schema === undefined ? new Map<string, Bounds>() : extractSchema(media.schema);
      if (!schema) return null;
      result.set(canonical, schema);
    }
  }
  return result;
}

function extractSuccess(value: unknown): Map<string, Map<string, Map<string, Bounds>>> | null {
  if (!record(value)) return null;
  const success = new Map<string, Map<string, Map<string, Bounds>>>();
  for (const status of Object.keys(value)) {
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
    const media = extractMediaTypes(response.content);
    if (!media) return null;
    if (status.startsWith('2')) success.set(status, media);
  }
  return success;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationResponses>();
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
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const success = extractSuccess(op.responses);
      if (!success) return null;
      result.set(JSON.stringify([path, method]), { path, method, success });
    }
  }
  return result;
}

function weakened(oldBounds: Bounds, current: Bounds): ('minLength' | 'maxLength')[] {
  const result: ('minLength' | 'maxLength')[] = [];
  if (
    oldBounds.minLength !== undefined &&
    (current.minLength === undefined || current.minLength < oldBounds.minLength)
  )
    result.push('minLength');
  if (
    oldBounds.maxLength !== undefined &&
    (current.maxLength === undefined || current.maxLength > oldBounds.maxLength)
  )
    result.push('maxLength');
  return result;
}

/** Compares weakened explicit string bounds on retained 2xx response properties. */
export function compareOpenApiResponseStringBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_STRING_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_STRING_BOUNDS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldMedia] of [...oldOperation.success].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const currentMedia = current.success.get(status);
      if (!currentMedia) continue;
      for (const [mediaType, oldProperties] of [...oldMedia].sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        const currentProperties = currentMedia.get(mediaType);
        if (!currentProperties) continue;
        for (const [property, oldBounds] of [...oldProperties].sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          const currentBounds = currentProperties.get(property);
          if (!currentBounds) continue;
          const fields = weakened(oldBounds, currentBounds);
          if (fields.length)
            diagnostics.push({
              code: 'weakened-response-string-bounds',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              mediaType,
              property,
              weakened: fields,
              evidenceLevel: 'static_tool',
            });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_STRING_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
