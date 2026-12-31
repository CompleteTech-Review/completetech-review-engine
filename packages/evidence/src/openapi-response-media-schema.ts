/** A narrow comparison of explicit inline OpenAPI 3.1 top-level JSON response shapes. */
export const OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitives = ['string', 'integer', 'number', 'boolean'] as const;
const ambiguousSchemaKeywords = [
  '$ref',
  '$dynamicRef',
  'allOf',
  'oneOf',
  'anyOf',
  'not',
  'if',
  'then',
  'else',
] as const;

type Method = (typeof methods)[number];
type Primitive = (typeof primitives)[number];
type Shape = { kind: 'object' } | { kind: 'array'; itemType: Primitive };
type OperationShapes = {
  path: string;
  method: Method;
  responses: Map<string, Map<string, Shape>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-response-media-shape';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      beforeShape: 'object' | 'array';
      afterShape: 'object' | 'array';
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'changed-response-array-item-type';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      beforeItemType: Primitive;
      afterItemType: Primitive;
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

function hasAmbiguousKeyword(schema: Record<string, unknown>): boolean {
  return ambiguousSchemaKeywords.some((keyword) => Object.hasOwn(schema, keyword));
}

function isJsonMediaType(canonical: string): boolean {
  return canonical === 'application/json' || canonical.endsWith('+json');
}

function extractShape(value: unknown): Shape | null {
  if (!record(value) || hasAmbiguousKeyword(value)) return null;
  if (value.type === 'object') return { kind: 'object' };
  if (value.type === 'array') {
    if (Object.hasOwn(value, 'prefixItems')) return null;
    if (!record(value.items) || hasAmbiguousKeyword(value.items)) return null;
    if (
      typeof value.items.type === 'string' &&
      (primitives as readonly string[]).includes(value.items.type)
    )
      return { kind: 'array', itemType: value.items.type as Primitive };
    return null;
  }
  return null;
}

function extractMediaShapes(value: unknown): Map<string, Shape> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const seen = new Set<string>();
  const shapes = new Map<string, Shape>();
  for (const key of Object.keys(value)) {
    // This subset accepts bare concrete type/subtype tokens, without parameters or wildcards.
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
    )
      return null;
    if (!isJsonMediaType(canonical)) continue;
    const shape = extractShape(media.schema);
    if (!shape) return null;
    shapes.set(canonical, shape);
  }
  return shapes;
}

function extractResponses(value: unknown): Map<string, Map<string, Shape>> | null {
  if (!record(value)) return null;
  const responses = new Map<string, Map<string, Shape>>();
  for (const status of Object.keys(value).sort(compareStrings)) {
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
    const mediaShapes = extractMediaShapes(response.content);
    if (!mediaShapes) return null;
    responses.set(status, mediaShapes);
  }
  return responses;
}

function extract(value: unknown): Map<string, OperationShapes> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationShapes>();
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
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const responses = extractResponses(op.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Compares top-level JSON response shapes and homogeneous primitive array item types
 * on retained operations, explicit HTTP status keys and canonical JSON media types.
 */
export function compareOpenApiResponseMediaSchemas(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    // Removed operations, statuses and media types have their own diagnostics.
    if (!currentOperation) continue;
    for (const [status, oldMedia] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentMedia = currentOperation.responses.get(status);
      if (!currentMedia) continue;
      for (const [mediaType, beforeShape] of [...oldMedia].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const afterShape = currentMedia.get(mediaType);
        if (!afterShape) continue;
        if (beforeShape.kind !== afterShape.kind) {
          diagnostics.push({
            code: 'changed-response-media-shape',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType,
            beforeShape: beforeShape.kind,
            afterShape: afterShape.kind,
            evidenceLevel: 'static_tool',
          });
        } else if (
          beforeShape.kind === 'array' &&
          afterShape.kind === 'array' &&
          beforeShape.itemType !== afterShape.itemType
        ) {
          diagnostics.push({
            code: 'changed-response-array-item-type',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType,
            beforeItemType: beforeShape.itemType,
            afterItemType: afterShape.itemType,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_MEDIA_SCHEMA_VERSION,
    status: 'complete',
    diagnostics,
  };
}
