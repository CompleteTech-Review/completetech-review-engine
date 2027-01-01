/** A narrow comparison of explicit multipart form part media type lists in decoded OpenAPI documents. */
export const OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const referenceKeys = new Set(['$ref', '$dynamicRef']);
const compositionKeys = ['allOf', 'oneOf', 'anyOf', 'not', 'if', 'then', 'else'] as const;

type Method = (typeof methods)[number];
type MultipartParts = ReadonlyMap<string, ReadonlySet<string>>;
type Operation = { path: string; method: Method; parts: MultipartParts | null };

export type OpenApiMultipartPartMediaLossDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'removed-multipart-part-media-type';
      readonly path: string;
      readonly method: Method;
      readonly property: string;
      readonly mediaType: string;
      readonly evidenceLevel: 'static_tool';
    };

export type OpenApiMultipartPartMediaLossResult = {
  readonly validatorVersion: typeof OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly OpenApiMultipartPartMediaLossDiagnostic[];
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

// Traverse ignored fields too, bounding work and refusing non-JSON, sparse or cyclic graphs.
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

function hasReference(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasReference);
  if (!record(value)) return false;
  return Object.keys(value).some((key) => referenceKeys.has(key) || hasReference(value[key]));
}

function hasComposition(value: Record<string, unknown>): boolean {
  return compositionKeys.some((key) => Object.hasOwn(value, key));
}

function isSimpleMediaToken(token: string): boolean {
  return /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(token);
}

function parseContentTypes(value: unknown): ReadonlySet<string> | null {
  if (typeof value !== 'string') return null;
  const result = new Set<string>();
  for (const rawPart of value.split(',')) {
    const item = rawPart.replace(/^[ \t]+|[ \t]+$/g, '');
    if (!isSimpleMediaToken(item)) return null;
    result.add(item.toLowerCase());
  }
  return result.size > 0 ? result : null;
}

function extractDeclaredSchemaProperties(schema: unknown): ReadonlySet<string> | null {
  if (
    !record(schema) ||
    hasReference(schema) ||
    hasComposition(schema) ||
    !only(schema, ['type', 'properties', 'required', 'additionalProperties', 'description']) ||
    schema.type !== 'object' ||
    (schema.description !== undefined && typeof schema.description !== 'string') ||
    (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')
  )
    return null;
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return null;
    const seenRequired = new Set<string>();
    for (const item of schema.required) {
      if (typeof item !== 'string' || item.length === 0 || seenRequired.has(item)) return null;
      seenRequired.add(item);
    }
  }
  const declared = new Set<string>();
  if (schema.properties === undefined) return declared;
  if (!record(schema.properties)) return null;
  const normalizedNames = new Set<string>();
  for (const name of Object.keys(schema.properties).sort(compareStrings)) {
    const normalizedName = name.toLowerCase();
    const propertySchema = schema.properties[name];
    if (
      name.length === 0 ||
      normalizedNames.has(normalizedName) ||
      !record(propertySchema) ||
      hasComposition(propertySchema)
    )
      return null;
    normalizedNames.add(normalizedName);
    declared.add(name);
  }
  return declared;
}

function extractMultipartParts(media: unknown): MultipartParts | null {
  if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
  if (media.examples !== undefined && !record(media.examples)) return null;
  let declaredProperties: ReadonlySet<string> | null = null;
  if (media.schema !== undefined) {
    declaredProperties = extractDeclaredSchemaProperties(media.schema);
    if (!declaredProperties) return null;
  }
  const parts = new Map<string, ReadonlySet<string>>();
  if (media.encoding === undefined) return parts;
  if (!record(media.encoding)) return null;
  const normalizedNames = new Set<string>();
  for (const name of Object.keys(media.encoding).sort(compareStrings)) {
    const normalizedName = name.toLowerCase();
    const encoding = media.encoding[name];
    if (
      name.length === 0 ||
      normalizedNames.has(normalizedName) ||
      (declaredProperties !== null && !declaredProperties.has(name)) ||
      !record(encoding) ||
      !only(encoding, ['contentType'])
    )
      return null;
    normalizedNames.add(normalizedName);
    if (encoding.contentType === undefined) continue;
    const mediaTypes = parseContentTypes(encoding.contentType);
    if (!mediaTypes) return null;
    parts.set(name, mediaTypes);
  }
  return parts;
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
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      let parts: MultipartParts | null = null;
      if (operation.requestBody !== undefined) {
        const body = operation.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          (body.description !== undefined && typeof body.description !== 'string') ||
          (body.required !== undefined && typeof body.required !== 'boolean') ||
          !record(body.content)
        )
          return null;
        const normalizedMedia = new Set<string>();
        for (const mediaType of Object.keys(body.content)) {
          if (!isSimpleMediaToken(mediaType)) return null;
          const canonical = mediaType.toLowerCase();
          if (normalizedMedia.has(canonical)) return null;
          normalizedMedia.add(canonical);
          const media = body.content[mediaType];
          if (canonical === 'multipart/form-data') {
            parts = extractMultipartParts(media);
            if (!parts) return null;
          } else if (
            !record(media) ||
            !only(media, ['schema', 'example', 'examples', 'encoding']) ||
            (media.schema !== undefined && !record(media.schema)) ||
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          ) {
            return null;
          }
        }
      }
      result.set(JSON.stringify([path, method]), { path, method, parts });
    }
  }
  return result;
}

function inconclusive(): OpenApiMultipartPartMediaLossResult {
  return {
    validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/**
 * Reports lost explicit part media type alternatives on retained multipart/form-data properties
 * when the encoding entry and its contentType list remain present on both sides.
 */
export function compareOpenApiMultipartPartMediaLoss(
  before: unknown,
  after: unknown,
): OpenApiMultipartPartMediaLossResult {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: OpenApiMultipartPartMediaLossDiagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.parts || !current.parts) continue;
    for (const [property, oldMediaTypes] of oldOperation.parts) {
      const newMediaTypes = current.parts.get(property);
      if (!newMediaTypes) continue;
      for (const mediaType of [...oldMediaTypes].sort(compareStrings)) {
        if (!newMediaTypes.has(mediaType)) {
          diagnostics.push({
            code: 'removed-multipart-part-media-type',
            path: oldOperation.path,
            method: oldOperation.method,
            property,
            mediaType,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
