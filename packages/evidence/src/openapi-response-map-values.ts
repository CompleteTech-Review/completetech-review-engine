/** A narrow comparison of primitive value types on retained JSON response maps. */
export const OPENAPI_RESPONSE_MAP_VALUES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitiveTypes = new Set(['string', 'integer', 'number', 'boolean']);
type Method = (typeof methods)[number];
type PrimitiveType = 'string' | 'integer' | 'number' | 'boolean';
type ResponseMedia = Map<string, PrimitiveType>;
type Operation = {
  path: string;
  method: Method;
  responses: Map<string, ResponseMedia>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'incompatible-response-map-value-type';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      location: 'additionalProperties';
      beforeType: PrimitiveType;
      afterType: PrimitiveType;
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

function isSubtype(sub: PrimitiveType, sup: PrimitiveType): boolean {
  return sub === sup || (sub === 'integer' && sup === 'number');
}

function extractMapValueType(value: unknown): PrimitiveType | null {
  if (!record(value) || !only(value, ['type', 'additionalProperties'])) return null;
  if (value.type !== 'object' || !record(value.additionalProperties)) return null;
  const additional = value.additionalProperties;
  if (!only(additional, ['type'])) return null;
  if (typeof additional.type !== 'string' || !primitiveTypes.has(additional.type)) return null;
  return additional.type as PrimitiveType;
}

function extractResponseContent(
  value: unknown,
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
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (!isJsonMediaType(canonical)) continue;
    const valueType = extractMapValueType(media.schema);
    if (!valueType) return { ok: false };
    result.set(canonical, valueType);
  }
  return { ok: true, media: result };
}

function extractResponses(value: unknown): Map<string, ResponseMedia> | null {
  if (!record(value)) return null;
  const result = new Map<string, ResponseMedia>();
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
    if (!content.ok) return null;
    result.set(status, content.media);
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
  ) {
    return null;
  }
  const result = new Map<string, Operation>();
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
  validatorVersion: typeof OPENAPI_RESPONSE_MAP_VALUES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Reports incompatible value-type changes on retained JSON response maps. */
export function compareOpenApiResponseMapValues(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_MAP_VALUES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [opKey, oldOperation] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldMediaMap] of [...oldOperation.responses].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const currentMediaMap = currentOperation.responses.get(status);
      if (!currentMediaMap) continue;
      for (const [mediaType, beforeType] of [...oldMediaMap].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const afterType = currentMediaMap.get(mediaType);
        if (afterType && !isSubtype(afterType, beforeType)) {
          diagnostics.push({
            code: 'incompatible-response-map-value-type',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType,
            location: 'additionalProperties',
            beforeType,
            afterType,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_MAP_VALUES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
