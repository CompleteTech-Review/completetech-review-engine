/** A narrow comparison of inline OpenAPI request array uniqueness constraints. */
export const OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type ArraySchema = { uniqueItems: boolean; maxItems: number | null };
type Operation = {
  path: string;
  method: Method;
  media: Map<string, Map<string | null, ArraySchema>>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-unique-request-items';
      path: string;
      method: Method;
      mediaType: string;
      property: string | null;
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

function arraySchema(value: unknown): ArraySchema | null {
  if (!record(value) || !only(value, ['type', 'uniqueItems', 'maxItems']) || value.type !== 'array')
    return null;
  if (
    (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean') ||
    (value.maxItems !== undefined && !validLimit(value.maxItems))
  )
    return null;
  return {
    uniqueItems: value.uniqueItems === true,
    maxItems: (value.maxItems as number | undefined) ?? null,
  };
}

function requestSchema(value: unknown): Map<string | null, ArraySchema> | null {
  if (!record(value)) return null;
  if (value.type === 'array') {
    const array = arraySchema(value);
    return array ? new Map([[null, array]]) : null;
  }
  if (!only(value, ['type', 'properties', 'required']) || value.type !== 'object') return null;
  if (
    (value.properties !== undefined && !record(value.properties)) ||
    (value.required !== undefined &&
      (!Array.isArray(value.required) || value.required.some((name) => typeof name !== 'string')))
  )
    return null;
  const result = new Map<string | null, ArraySchema>();
  if (value.properties === undefined) return result;
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const property = value.properties[name];
    if (!record(property) || typeof property.type !== 'string') return null;
    if (property.type === 'array') {
      const array = arraySchema(property);
      if (!array) return null;
      result.set(name, array);
    } else if (
      !only(property, ['type']) ||
      !['string', 'number', 'integer', 'boolean', 'null'].includes(property.type)
    ) {
      return null;
    }
  }
  return result;
}

function requestMedia(value: unknown): Map<string, Map<string | null, ArraySchema>> | null {
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return null;
  const result = new Map<string, Map<string | null, ArraySchema>>();
  for (const mediaType of Object.keys(value.content).sort(compareStrings)) {
    const media = value.content[mediaType];
    if (!record(media) || !only(media, ['schema']) || media.schema === undefined) return null;
    const arrays = requestSchema(media.schema);
    if (!arrays) return null;
    result.set(mediaType, arrays);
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
      let media = new Map<string, Map<string | null, ArraySchema>>();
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
      OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION as typeof OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares matching inline request arrays for newly enabled uniqueness. */
export function compareOpenApiRequestUniqueItems(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION;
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
    for (const [mediaType, oldArrays] of [...oldOperation.media].sort(([a], [b]) =>
      compareStrings(a, b),
    )) {
      const newArrays = current.media.get(mediaType);
      if (!newArrays) continue;
      for (const [property, oldArray] of [...oldArrays].sort(([a], [b]) =>
        compareStrings(a ?? '', b ?? ''),
      )) {
        const newArray = newArrays.get(property);
        if (
          newArray?.uniqueItems === true &&
          !oldArray.uniqueItems &&
          (oldArray.maxItems === null || oldArray.maxItems > 1)
        )
          diagnostics.push({
            code: 'new-unique-request-items',
            path: current.path,
            method: current.method,
            mediaType,
            property,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_UNIQUE_ITEMS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
