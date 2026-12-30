/** A narrow comparison of JSON object size bounds on OpenAPI response bodies. */
export const OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ObjectBounds = { minProperties: number; maxProperties: number | null };
type BoundEntry = { objectPath: readonly string[]; bounds: ObjectBounds };
type Reason = 'lowered-min-properties' | 'raised-max-properties' | 'removed-max-properties';
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, Map<string, Map<string, BoundEntry>>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'relaxed-response-object-bounds';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      objectPath: readonly string[];
      reasons: readonly Reason[];
      before: ObjectBounds;
      after: ObjectBounds;
      evidenceLevel: 'static_tool';
    };

const scalarTypes = new Set(['string', 'number', 'integer', 'boolean', 'null']);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareStringArrays(a: readonly string[], b: readonly string[]): number {
  const limit = Math.min(a.length, b.length);
  for (let index = 0; index < limit; index++) {
    const order = compareStrings(a[index]!, b[index]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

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

function isJsonMediaType(mediaType: string): boolean {
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function extractObjectBounds(
  value: unknown,
  objectPath: readonly string[],
  out: Map<string, BoundEntry>,
): boolean {
  if (!record(value) || typeof value.type !== 'string') return false;
  if (scalarTypes.has(value.type)) {
    if (
      !only(value, ['type', 'enum', 'format', 'description', 'title']) ||
      Object.hasOwn(value, 'minProperties') ||
      Object.hasOwn(value, 'maxProperties')
    ) {
      return false;
    }
    return true;
  }
  if (value.type !== 'object') return false;
  if (
    !only(value, [
      'type',
      'properties',
      'required',
      'additionalProperties',
      'minProperties',
      'maxProperties',
    ])
  ) {
    return false;
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return false;
    const seen = new Set<string>();
    for (const item of value.required) {
      if (typeof item !== 'string' || seen.has(item)) return false;
      seen.add(item);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return false;
  }
  let minProperties = 0;
  if (value.minProperties !== undefined) {
    const parsedMin = nonNegativeInteger(value.minProperties);
    if (parsedMin === null) return false;
    minProperties = parsedMin;
  }
  let maxProperties: number | null = null;
  if (value.maxProperties !== undefined) {
    const parsedMax = nonNegativeInteger(value.maxProperties);
    if (parsedMax === null) return false;
    maxProperties = parsedMax;
  }
  if (maxProperties !== null && minProperties > maxProperties) return false;
  out.set(JSON.stringify(objectPath), {
    objectPath,
    bounds: { minProperties, maxProperties },
  });
  if (value.properties !== undefined) {
    if (!record(value.properties)) return false;
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!extractObjectBounds(value.properties[name], [...objectPath, name], out)) return false;
    }
  }
  return true;
}

function extractResponseContent(value: unknown): Map<string, Map<string, BoundEntry>> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const seen = new Set<string>();
  const result = new Map<string, Map<string, BoundEntry>>();
  for (const key of Object.keys(value).sort(compareStrings)) {
    // Accept bare concrete type/subtype tokens, matching response media delta conventions.
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return null;
    }
    if (!isJsonMediaType(canonical)) continue;
    if (media.schema === undefined) return null;
    const bounds = new Map<string, BoundEntry>();
    if (!extractObjectBounds(media.schema, [], bounds)) return null;
    result.set(canonical, bounds);
  }
  return result;
}

function extractResponses(
  value: unknown,
): Map<string, Map<string, Map<string, BoundEntry>>> | null {
  if (!record(value)) return null;
  const result = new Map<string, Map<string, Map<string, BoundEntry>>>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    ) {
      return null;
    }
    const content = extractResponseContent(response.content);
    if (!content) return null;
    result.set(status, content);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, OperationResponses>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    ) {
      return null;
    }
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares relaxed JSON object size bounds on retained OpenAPI response bodies. */
export function compareOpenApiResponseObjectBounds(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldMediaMap] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentMediaMap = currentOperation.responses.get(status);
      if (!currentMediaMap) continue;
      for (const [mediaType, oldBoundsMap] of [...oldMediaMap].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const currentBoundsMap = currentMediaMap.get(mediaType);
        if (!currentBoundsMap) continue;
        for (const [objectKey, oldEntry] of [...oldBoundsMap].sort(([, a], [, b]) =>
          compareStringArrays(a.objectPath, b.objectPath),
        )) {
          const currentEntry = currentBoundsMap.get(objectKey);
          if (!currentEntry) continue;
          const reasons: Reason[] = [];
          if (currentEntry.bounds.minProperties < oldEntry.bounds.minProperties) {
            reasons.push('lowered-min-properties');
          }
          if (oldEntry.bounds.maxProperties !== null) {
            if (currentEntry.bounds.maxProperties === null) {
              reasons.push('removed-max-properties');
            } else if (currentEntry.bounds.maxProperties > oldEntry.bounds.maxProperties) {
              reasons.push('raised-max-properties');
            }
          }
          if (reasons.length > 0) {
            diagnostics.push({
              code: 'relaxed-response-object-bounds',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              mediaType,
              objectPath: oldEntry.objectPath,
              reasons: reasons.sort(compareStrings),
              before: oldEntry.bounds,
              after: currentEntry.bounds,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_OBJECT_BOUNDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
