/** A narrow comparison of narrowed inline string enums on top-level JSON request body properties. */
export const OPENAPI_BODY_ENUM_NARROWING_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const compositionKeywords = ['oneOf', 'anyOf', 'allOf', 'not'] as const;
type Method = (typeof methods)[number];
type PropertyEnums = Map<string, readonly string[] | null>;
type Operation = { path: string; method: Method; properties: PropertyEnums | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'narrowed-request-body-enum';
      path: string;
      method: Method;
      property: string;
      removedValues: readonly string[];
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

function extractPropertyEnum(
  value: unknown,
): { ok: true; values: readonly string[] | null } | { ok: false } {
  if (!record(value)) return { ok: false };
  if (Object.hasOwn(value, '$ref') || compositionKeywords.some((k) => Object.hasOwn(value, k))) {
    return { ok: false };
  }
  if (!Object.hasOwn(value, 'enum')) return { ok: true, values: null };
  if (!only(value, ['type', 'enum'])) return { ok: false };
  if (value.type !== 'string' || !Array.isArray(value.enum) || value.enum.length === 0) {
    return { ok: false };
  }
  const seen = new Set<string>();
  for (const item of value.enum) {
    if (typeof item !== 'string' || seen.has(item)) return { ok: false };
    seen.add(item);
  }
  return { ok: true, values: [...seen].sort(compareStrings) };
}

function extractJsonObjectProperties(value: unknown): PropertyEnums | null {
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
  const properties: PropertyEnums = new Map();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const parsed = extractPropertyEnum(value.properties[name]);
    if (!parsed.ok) return null;
    properties.set(name, parsed.values);
  }
  return properties;
}

function extractRequestContent(
  value: unknown,
): { ok: true; properties: PropertyEnums | null } | { ok: false } {
  if (!record(value)) return { ok: false };
  const seen = new Set<string>();
  let jsonMedia: Record<string, unknown> | null = null;
  for (const key of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return { ok: false };
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (canonical === 'application/json') jsonMedia = media;
  }
  if (!jsonMedia) return { ok: true, properties: null };
  const properties = extractJsonObjectProperties(jsonMedia.schema);
  if (!properties) return { ok: false };
  return { ok: true, properties };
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
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      ) {
        return null;
      }
      let properties: PropertyEnums | null = null;
      if (operation.requestBody !== undefined) {
        const requestBody = operation.requestBody;
        if (
          !record(requestBody) ||
          !only(requestBody, ['description', 'required', 'content']) ||
          (requestBody.description !== undefined && typeof requestBody.description !== 'string') ||
          (requestBody.required !== undefined && typeof requestBody.required !== 'boolean')
        ) {
          return null;
        }
        const content = extractRequestContent(requestBody.content);
        if (!content.ok) return null;
        properties = content.properties;
      }
      result.set(JSON.stringify([path, method]), { path, method, properties });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_BODY_ENUM_NARROWING_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Reports removed inline string enum values on shared top-level JSON request body properties. */
export function compareOpenApiBodyEnumNarrowing(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_BODY_ENUM_NARROWING_VERSION;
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
    if (!currentOperation || !oldOperation.properties || !currentOperation.properties) continue;
    for (const [property, oldEnum] of oldOperation.properties) {
      if (!oldEnum) continue;
      const currentEnum = currentOperation.properties.get(property) ?? null;
      if (!currentEnum) continue;
      const retained = new Set(currentEnum);
      const removedValues = oldEnum.filter((item) => !retained.has(item));
      if (removedValues.length > 0) {
        diagnostics.push({
          code: 'narrowed-request-body-enum',
          path: oldOperation.path,
          method: oldOperation.method,
          property,
          removedValues,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_BODY_ENUM_NARROWING_VERSION,
    status: 'complete',
    diagnostics,
  };
}
