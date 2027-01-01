/** A bounded comparison of inline request media defaults against top-level required keys. */
export const OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Media = { defaultValue: Record<string, unknown>; required: readonly string[] };
type Operation = { path: string; method: Method; media: Map<string, Media> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'request-media-default-missing-required-keys';
      cause: 'required-keys-added' | 'default-dropped-keys';
      path: string;
      method: Method;
      mediaType: string;
      missingKeys: readonly string[];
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
function parseMedia(value: unknown): Media | null | false {
  if (!record(value) || !only(value, ['schema', 'example', 'examples', 'encoding'])) return false;
  if (value.schema === undefined || !record(value.schema)) return null;
  const schema = value.schema;
  if (schema.type !== 'object') return null;
  if (!only(schema, ['type', 'properties', 'required', 'default'])) return false;
  if (!Object.hasOwn(schema, 'default')) return null;
  if (!record(schema.default)) return false;
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) || schema.required.some((key) => typeof key !== 'string'))
  )
    return false;
  const required =
    schema.required === undefined
      ? []
      : [...new Set(schema.required as string[])].sort(compareStrings);
  if (required.length > 100) return false;
  return { defaultValue: schema.default, required };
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
      const media = new Map<string, Media>();
      if (op.requestBody !== undefined) {
        const body = op.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          !record(body.content)
        )
          return null;
        for (const mediaType of Object.keys(body.content).sort(compareStrings)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const parsed = parseMedia(body.content[mediaType]);
          if (parsed === false) return null;
          if (parsed) media.set(mediaType, parsed);
        }
      }
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}
function sameDefault(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ak = Object.keys(a).sort(compareStrings);
  const bk = Object.keys(b).sort(compareStrings);
  return ak.length === bk.length && ak.every((key, index) => key === bk[index]);
}

/** Reports newly missing top-level required members in retained inline media defaults. */
export function compareOpenApiRequestMediaDefaultFit(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  let work = 0;
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [mediaType, oldMedia] of oldOperation.media) {
      const next = current.media.get(mediaType);
      if (!next) continue;
      if (++work > 20000)
        return {
          validatorVersion: OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      const oldMissing = new Set(
        oldMedia.required.filter((name) => !Object.hasOwn(oldMedia.defaultValue, name)),
      );
      const missingKeys = next.required
        .filter((name) => !Object.hasOwn(next.defaultValue, name) && !oldMissing.has(name))
        .sort(compareStrings);
      if (missingKeys.length === 0) continue;
      diagnostics.push({
        code: 'request-media-default-missing-required-keys',
        cause: sameDefault(oldMedia.defaultValue, next.defaultValue)
          ? 'required-keys-added'
          : 'default-dropped-keys',
        path: current.path,
        method: current.method,
        mediaType,
        missingKeys,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_MEDIA_DEFAULT_FIT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
