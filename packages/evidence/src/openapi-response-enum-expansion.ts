/** A narrow comparison of expanded inline string enums on top-level JSON response properties. */
export const OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type PropertyEnums = Map<string, readonly string[] | null>;
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, PropertyEnums | null>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'expanded-response-enum';
      path: string;
      method: Method;
      status: string;
      property: string;
      addedValues: readonly string[];
      addedCount: number;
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

function extractEnum(value: unknown): readonly string[] | null {
  if (!record(value) || !only(value, ['type', 'enum'])) return null;
  if (value.type !== 'string' || !Array.isArray(value.enum) || value.enum.length === 0) return null;
  const seen = new Set<string>();
  for (const item of value.enum) {
    if (typeof item !== 'string' || seen.has(item)) return null;
    seen.add(item);
  }
  return [...seen].sort(compareStrings);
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
    properties.set(name, extractEnum(value.properties[name]));
  }
  return properties;
}

function extractResponseContent(
  value: unknown,
): { ok: true; properties: PropertyEnums | null } | { ok: false } {
  if (value === undefined) return { ok: true, properties: null };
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

function extractResponses(value: unknown): Map<string, PropertyEnums | null> | null {
  if (!record(value)) return null;
  const result = new Map<string, PropertyEnums | null>();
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
    const content = extractResponseContent(response.content);
    if (!content.ok) return null;
    result.set(status, content.properties);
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
  validatorVersion: typeof OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only inline string enum expansions on retained JSON properties. */
export function compareOpenApiResponseEnumExpansions(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION;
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
    for (const [status, oldProperties] of oldOperation.responses) {
      const currentProperties = currentOperation.responses.get(status);
      if (!oldProperties || !currentProperties) continue;
      for (const [property, oldEnum] of oldProperties) {
        if (!currentProperties.has(property)) continue;
        const currentEnum = currentProperties.get(property) ?? null;
        if (!oldEnum || !currentEnum) return inconclusive();
        const existing = new Set(oldEnum);
        const addedValues = currentEnum.filter((value) => !existing.has(value));
        if (addedValues.length > 0) {
          diagnostics.push({
            code: 'expanded-response-enum',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            property,
            addedValues,
            addedCount: addedValues.length,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_ENUM_EXPANSION_VERSION,
    status: 'complete',
    diagnostics,
  };
}
