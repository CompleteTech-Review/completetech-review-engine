/** A narrow comparison of inline OpenAPI JSON request string length limits. */
export const OPENAPI_REQUEST_STRING_LIMITS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Limits = { minLength: number; maxLength: number | null };
type Operation = { path: string; method: Method; media: Map<string, Map<string, Limits>> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'increased-min-length';
      path: string;
      method: Method;
      mediaType: string;
      property: string;
      beforeLimit: number;
      afterLimit: number;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'decreased-max-length';
      path: string;
      method: Method;
      mediaType: string;
      property: string;
      beforeLimit: number | null;
      afterLimit: number;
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

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function schemaProperties(value: unknown): Map<string, Limits> | null {
  if (!record(value) || !only(value, ['type', 'properties', 'required']) || value.type !== 'object')
    return null;
  if (value.properties === undefined) return new Map();
  if (!record(value.properties)) return null;
  const result = new Map<string, Limits>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const property = value.properties[name];
    if (!record(property)) return null;
    if (property.type !== 'string') {
      // Type is owned by the type comparator; still reject refs/compositions and malformed types.
      if (
        !only(property, ['type']) ||
        typeof property.type !== 'string' ||
        ['object', 'array'].includes(property.type)
      )
        return null;
      continue;
    }
    if (!only(property, ['type', 'minLength', 'maxLength', 'enum', 'format', 'pattern']))
      return null;
    if (
      (property.minLength !== undefined && !validLimit(property.minLength)) ||
      (property.maxLength !== undefined && !validLimit(property.maxLength))
    )
      return null;
    const minLength = (property.minLength as number | undefined) ?? 0;
    const maxLength = (property.maxLength as number | undefined) ?? null;
    if (maxLength !== null && minLength > maxLength) return null;
    result.set(name, { minLength, maxLength });
  }
  return result;
}

function requestMedia(value: unknown): Map<string, Map<string, Limits>> | null {
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean')
  )
    return null;
  if (value.content === undefined || !record(value.content)) return null;
  const result = new Map<string, Map<string, Limits>>();
  for (const mediaType of Object.keys(value.content).sort(compareStrings)) {
    if (mediaType !== 'application/json') continue;
    const media = value.content[mediaType];
    if (!record(media) || !only(media, ['schema'])) return null;
    if (media.schema === undefined) return null;
    const properties = schemaProperties(media.schema);
    if (!properties) return null;
    result.set(mediaType, properties);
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
      let media = new Map<string, Map<string, Limits>>();
      if (operation.requestBody !== undefined) {
        const extracted = requestMedia(operation.requestBody);
        if (!extracted) return null;
        media = extracted;
      }
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion:
      OPENAPI_REQUEST_STRING_LIMITS_VERSION as typeof OPENAPI_REQUEST_STRING_LIMITS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares matching inline JSON request string properties on retained operations and media types. */
export function compareOpenApiRequestStringLimits(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_STRING_LIMITS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  const operations = [...oldOperations].sort(([, a], [, b]) =>
    compareStrings(JSON.stringify([a.path, a.method]), JSON.stringify([b.path, b.method])),
  );
  for (const [key, oldOperation] of operations) {
    const current = newOperations.get(key);
    if (!current) continue;
    for (const [mediaType, oldProperties] of [...oldOperation.media].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const newProperties = current.media.get(mediaType);
      if (!newProperties) continue;
      for (const [property, oldLimits] of [...oldProperties].sort(([a], [b]) =>
        compareStrings(a, b),
      )) {
        const newLimits = newProperties.get(property);
        if (!newLimits) continue;
        if (newLimits.minLength > oldLimits.minLength)
          diagnostics.push({
            code: 'increased-min-length',
            path: current.path,
            method: current.method,
            mediaType,
            property,
            beforeLimit: oldLimits.minLength,
            afterLimit: newLimits.minLength,
            evidenceLevel: 'static_tool',
          });
        if (
          newLimits.maxLength !== null &&
          (oldLimits.maxLength === null || newLimits.maxLength < oldLimits.maxLength)
        )
          diagnostics.push({
            code: 'decreased-max-length',
            path: current.path,
            method: current.method,
            mediaType,
            property,
            beforeLimit: oldLimits.maxLength,
            afterLimit: newLimits.maxLength,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_STRING_LIMITS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
