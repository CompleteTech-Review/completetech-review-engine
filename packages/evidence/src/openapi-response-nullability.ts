/** A narrow comparison of widened nullability on retained OpenAPI 3.0 JSON response properties. */
export const OPENAPI_RESPONSE_NULLABILITY_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitiveTypes = new Set(['string', 'number', 'integer', 'boolean']);
type Method = (typeof methods)[number];
type PrimitiveType = 'string' | 'number' | 'integer' | 'boolean';
type PropertyNullability = { type: PrimitiveType; nullable: boolean };
type MediaProperties = Map<string, PropertyNullability>;
type ResponseMedia = Map<string, MediaProperties>;
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, ResponseMedia>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'widened-response-nullability';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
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

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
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

function isJsonMediaType(canonical: string): boolean {
  return canonical === 'application/json' || canonical.endsWith('+json');
}

function extractPrimitiveProperty(value: unknown): PropertyNullability | null {
  if (!record(value) || !only(value, ['type', 'nullable'])) return null;
  if (typeof value.type !== 'string' || !primitiveTypes.has(value.type)) return null;
  if (Object.hasOwn(value, 'nullable')) {
    if (typeof value.nullable !== 'boolean') return null;
    return { type: value.type as PrimitiveType, nullable: value.nullable };
  }
  // Omitted nullable is equivalent to false for the supported OpenAPI 3.0 typed subset.
  return { type: value.type as PrimitiveType, nullable: false };
}

function extractJsonObjectProperties(value: unknown): MediaProperties | null {
  if (!record(value) || !only(value, ['type', 'properties', 'required', 'additionalProperties'])) {
    return null;
  }
  if (value.type !== 'object' || !record(value.properties)) return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const item of value.required) {
      if (typeof item !== 'string' || seen.has(item)) return null;
      seen.add(item);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return null;
  }
  const properties: MediaProperties = new Map();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const property = extractPrimitiveProperty(value.properties[name]);
    if (!property) return null;
    properties.set(name, property);
  }
  return properties;
}

function extractResponseContent(
  value: unknown,
  extractJsonSchemas: boolean,
): { ok: true; media: ResponseMedia } | { ok: false } {
  const result: ResponseMedia = new Map();
  if (value === undefined) return { ok: true, media: result };
  if (!record(value)) return { ok: false };
  const canonicalKeys: Array<{ raw: string; canonical: string }> = [];
  const seen = new Set<string>();
  for (const raw of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(raw)) return { ok: false };
    const canonical = raw.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    canonicalKeys.push({ raw, canonical });
  }
  canonicalKeys.sort((a, b) => compareStrings(a.canonical, b.canonical));
  for (const { raw, canonical } of canonicalKeys) {
    const media = value[raw];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (extractJsonSchemas && isJsonMediaType(canonical)) {
      const properties = extractJsonObjectProperties(media.schema);
      if (!properties) return { ok: false };
      result.set(canonical, properties);
    }
  }
  return { ok: true, media: result };
}

function extractResponses(value: unknown): Map<string, ResponseMedia> | null {
  if (!record(value)) return null;
  const result = new Map<string, ResponseMedia>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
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
    const isSuccess = status.startsWith('2');
    const content = extractResponseContent(response.content, isSuccess);
    if (!content.ok) return null;
    if (isSuccess) result.set(status, content.media);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    // Only OpenAPI 3.0.x uses the boolean nullable keyword; 3.1.x unions stay inconclusive.
    !/^3\.0\.\d+$/.test(value.openapi) ||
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
  validatorVersion: typeof OPENAPI_RESPONSE_NULLABILITY_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only widened nullability on retained OpenAPI 3.0 JSON properties. */
export function compareOpenApiResponseNullability(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_NULLABILITY_VERSION;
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
    for (const [status, oldMediaMap] of oldOperation.responses) {
      const currentMediaMap = currentOperation.responses.get(status);
      if (!currentMediaMap) continue;
      for (const [mediaType, oldProperties] of oldMediaMap) {
        const currentProperties = currentMediaMap.get(mediaType);
        if (!currentProperties) continue;
        for (const [property, oldProperty] of oldProperties) {
          if (!currentProperties.has(property)) continue;
          const currentProperty = currentProperties.get(property)!;
          // Exclude type substitutions even if nullable also becomes true.
          if (oldProperty.type !== currentProperty.type) continue;
          if (!oldProperty.nullable && currentProperty.nullable) {
            diagnostics.push({
              code: 'widened-response-nullability',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              mediaType,
              property,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_NULLABILITY_VERSION,
    status: 'complete',
    diagnostics,
  };
}
