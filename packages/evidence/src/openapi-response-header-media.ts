/** A narrow comparison of declared media types on inline OpenAPI response headers. */
export const OPENAPI_RESPONSE_HEADER_MEDIA_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type HeaderMedia = {
  path: string;
  method: Method;
  statuses: Map<string, Map<string, string | null>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-response-header-media-type';
      path: string;
      method: Method;
      status: string;
      header: string;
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

function extractHeaderMedia(value: unknown): Map<string, string | null> | null {
  if (value === undefined) return new Map();
  if (!record(value)) return null;
  const result = new Map<string, string | null>();
  const seen = new Set<string>();
  for (const name of Object.keys(value)) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(name)) return null;
    const key = name.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    const header = value[name];
    if (
      !record(header) ||
      !only(header, [
        'description',
        'required',
        'deprecated',
        'allowEmptyValue',
        'style',
        'explode',
        'allowReserved',
        'schema',
        'example',
        'examples',
        'content',
      ]) ||
      (header.description !== undefined && typeof header.description !== 'string') ||
      (header.required !== undefined && typeof header.required !== 'boolean') ||
      (header.deprecated !== undefined && typeof header.deprecated !== 'boolean') ||
      (header.allowEmptyValue !== undefined && typeof header.allowEmptyValue !== 'boolean') ||
      (header.style !== undefined && typeof header.style !== 'string') ||
      (header.explode !== undefined && typeof header.explode !== 'boolean') ||
      (header.allowReserved !== undefined && typeof header.allowReserved !== 'boolean') ||
      (header.schema !== undefined && !record(header.schema)) ||
      (header.examples !== undefined && !record(header.examples)) ||
      (header.content !== undefined && !record(header.content)) ||
      (header.schema !== undefined && header.content !== undefined)
    )
      return null;
    if (header.content === undefined) {
      if (key !== 'content-type') result.set(key, null);
      continue;
    }
    const mediaKeys = Object.keys(header.content);
    if (mediaKeys.length !== 1) return null;
    const mediaType = mediaKeys[0]!;
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
    const media = header.content[mediaType];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    )
      return null;
    if (key !== 'content-type') result.set(key, mediaType.toLowerCase());
  }
  return result;
}

function extract(value: unknown): Map<string, HeaderMedia> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, HeaderMedia>();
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
          (typeof op.operationId !== 'string' || op.operationId.length > 128)) ||
        !record(op.responses)
      )
        return null;
      const statuses = new Map<string, Map<string, string | null>>();
      for (const status of Object.keys(op.responses)) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = op.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'content', 'headers', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.content !== undefined && !record(response.content)) ||
          (response.links !== undefined && !record(response.links))
        )
          return null;
        const headers = extractHeaderMedia(response.headers);
        if (!headers) return null;
        statuses.set(status, headers);
      }
      result.set(JSON.stringify([path, method]), { path, method, statuses });
    }
  }
  return result;
}

/** Reports loss or replacement of one declared media type on a retained response header. */
export function compareOpenApiResponseHeaderMedia(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_HEADER_MEDIA_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_HEADER_MEDIA_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [status, oldHeaders] of [...oldOperation.statuses].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const currentHeaders = current.statuses.get(status);
      if (!currentHeaders) continue;
      for (const [header, mediaType] of [...oldHeaders].sort(([a], [b]) => a.localeCompare(b))) {
        if (
          mediaType !== null &&
          currentHeaders.has(header) &&
          currentHeaders.get(header) !== mediaType
        )
          diagnostics.push({
            code: 'lost-response-header-media-type',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            header,
            mediaType,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_HEADER_MEDIA_VERSION,
    status: 'complete',
    diagnostics,
  };
}
