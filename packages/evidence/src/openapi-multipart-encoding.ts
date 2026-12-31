/** A narrow comparison of explicit multipart part media declarations in decoded OpenAPI documents. */
export const OPENAPI_MULTIPART_ENCODING_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Part = { name: string; mediaTypes: ReadonlySet<string> };
type Operation = { path: string; method: Method; parts: ReadonlyMap<string, Part> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-multipart-part-media-type';
      path: string;
      method: Method;
      part: string;
      mediaType: string;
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

function hasReference(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasReference);
  if (!record(value)) return false;
  return Object.keys(value).some((key) => key === '$ref' || hasReference(value[key]));
}

function parseContentTypes(value: unknown): ReadonlySet<string> | null {
  if (typeof value !== 'string') return null;
  const result = new Set<string>();
  for (const item of value.split(',').map((part) => part.trim())) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(item) || item.includes('*'))
      return null;
    const canonical = item.toLowerCase();
    if (result.has(canonical)) return null;
    result.add(canonical);
  }
  return result.size > 0 ? result : null;
}

function extractParts(media: unknown): ReadonlyMap<string, Part> | null {
  if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
  if (
    (media.schema !== undefined && (!record(media.schema) || hasReference(media.schema))) ||
    (media.examples !== undefined && !record(media.examples)) ||
    !record(media.encoding) ||
    Object.keys(media.encoding).length === 0
  )
    return null;
  const parts = new Map<string, Part>();
  const normalizedNames = new Set<string>();
  for (const name of Object.keys(media.encoding).sort()) {
    const normalizedName = name.toLowerCase();
    const encoding = media.encoding[name];
    if (
      name.length === 0 ||
      normalizedNames.has(normalizedName) ||
      !record(encoding) ||
      !only(encoding, ['contentType'])
    )
      return null;
    const mediaTypes = parseContentTypes(encoding.contentType);
    if (!mediaTypes) return null;
    normalizedNames.add(normalizedName);
    parts.set(name, { name, mediaTypes });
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
      let parts: ReadonlyMap<string, Part> | null = null;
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
        const mediaKeys = Object.keys(body.content);
        const normalizedMedia = new Set<string>();
        for (const mediaType of mediaKeys) {
          const normalized = mediaType.toLowerCase();
          if (normalizedMedia.has(normalized)) return null;
          normalizedMedia.add(normalized);
          const media = body.content[mediaType];
          if (/^multipart\/form-data$/i.test(mediaType)) {
            parts = extractParts(media);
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

/** Reports removed explicit part media types only on retained operations and named parts. */
export function compareOpenApiMultipartEncoding(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_MULTIPART_ENCODING_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_MULTIPART_ENCODING_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.parts || !current.parts) continue;
    for (const [name, oldPart] of oldOperation.parts) {
      const newPart = current.parts.get(name);
      if (!newPart) continue;
      for (const mediaType of [...oldPart.mediaTypes].sort()) {
        if (!newPart.mediaTypes.has(mediaType))
          diagnostics.push({
            code: 'removed-multipart-part-media-type',
            path: oldOperation.path,
            method: oldOperation.method,
            part: name,
            mediaType,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_MULTIPART_ENCODING_VERSION,
    status: 'complete',
    diagnostics,
  };
}
