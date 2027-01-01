/** A narrow comparison of primitive types on common inline OpenAPI request properties. */
export const OPENAPI_REQUEST_PROPERTY_TYPES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type PrimitiveType = 'string' | 'number' | 'integer' | 'boolean';
type Operation = { path: string; method: Method; media: Map<string, unknown> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code:
        | 'widened-request-property-type'
        | 'narrowed-request-property-type'
        | 'changed-request-property-type';
      path: string;
      method: Method;
      mediaType: string;
      propertyPath: readonly string[];
      oldType: PrimitiveType;
      newType: PrimitiveType;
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

function requestMedia(value: unknown): Map<string, unknown> | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  const media = new Map<string, unknown>();
  for (const name of Object.keys(value.content).sort(compareStrings)) {
    const entry = value.content[name];
    if (!record(entry) || !only(entry, ['schema']) || !Object.hasOwn(entry, 'schema'))
      return undefined;
    media.set(name, entry.schema);
  }
  return media;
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
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const media = requestMedia(op.requestBody);
      if (media === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, media: media ?? new Map() });
    }
  }
  return result;
}

function primitive(value: unknown): PrimitiveType | null {
  if (!record(value) || !only(value, ['type', 'nullable'])) return null;
  if (value.nullable !== undefined && typeof value.nullable !== 'boolean') return null;
  if (Array.isArray(value.type)) {
    if (
      value.type.length !== 2 ||
      !value.type.includes('null') ||
      value.type.filter((item) => item !== 'null').length !== 1
    )
      return null;
    const base = value.type.find((item) => item !== 'null');
    return base === 'string' || base === 'number' || base === 'integer' || base === 'boolean'
      ? base
      : null;
  }
  return value.type === 'string' ||
    value.type === 'number' ||
    value.type === 'integer' ||
    value.type === 'boolean'
    ? value.type
    : null;
}

function objectProperties(value: unknown): Record<string, unknown> | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'nullable']) ||
    value.type !== 'object' ||
    (value.nullable !== undefined && typeof value.nullable !== 'boolean') ||
    (value.properties !== undefined && !record(value.properties))
  )
    return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const names = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || names.has(name)) return null;
      names.add(name);
    }
  }
  return (value.properties as Record<string, unknown> | undefined) ?? {};
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_PROPERTY_TYPES_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_PROPERTY_TYPES_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares changed primitive types on common properties in retained request media representations. */
export function compareOpenApiRequestPropertyTypes(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_PROPERTY_TYPES_VERSION;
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
    const current = newOperations.get(opKey);
    if (!current) continue;
    const currentOperation = current;
    for (const [mediaType, oldSchema] of [...oldOperation.media].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      if (!current.media.has(mediaType)) continue;
      const oldProperties = objectProperties(oldSchema);
      const newProperties = objectProperties(current.media.get(mediaType));
      if (!oldProperties || !newProperties) return inconclusive();
      const pending: Diagnostic[] = [];
      function compareProperties(
        oldSet: Record<string, unknown>,
        newSet: Record<string, unknown>,
        propertyPath: string[],
      ): boolean {
        for (const name of Object.keys(oldSet)
          .filter((key) => Object.hasOwn(newSet, key))
          .sort(compareStrings)) {
          const oldValue = oldSet[name];
          const newValue = newSet[name];
          const oldType = primitive(oldValue);
          const newType = primitive(newValue);
          if (oldType && newType) {
            if (oldType !== newType) {
              pending.push({
                code:
                  oldType === 'integer' && newType === 'number'
                    ? 'widened-request-property-type'
                    : oldType === 'number' && newType === 'integer'
                      ? 'narrowed-request-property-type'
                      : 'changed-request-property-type',
                path: currentOperation.path,
                method: currentOperation.method,
                mediaType,
                propertyPath: [...propertyPath, name],
                oldType,
                newType,
                evidenceLevel: 'static_tool',
              });
            }
            continue;
          }
          const oldObject = objectProperties(oldValue);
          const newObject = objectProperties(newValue);
          if (
            !oldObject ||
            !newObject ||
            !compareProperties(oldObject, newObject, [...propertyPath, name])
          )
            return false;
        }
        return true;
      }
      if (!compareProperties(oldProperties, newProperties, [])) return inconclusive();
      diagnostics.push(...pending);
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_PROPERTY_TYPES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
