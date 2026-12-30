/** A narrow comparison of inline minProperties and maxProperties bounds on request objects. */
export const OPENAPI_REQUEST_OBJECT_LIMITS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const compositionKeywords = ['oneOf', 'anyOf', 'allOf', 'not'] as const;
type Method = (typeof methods)[number];
type BoundKeyword = 'minProperties' | 'maxProperties';
type PropertyLimits = {
  propertyPath: readonly string[];
  minProperties: number | undefined;
  maxProperties: number | undefined;
};
type MediaLimits = Map<string, PropertyLimits>;
type Operation = {
  path: string;
  method: Method;
  mediaTypes: Map<string, MediaLimits> | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'tightened-request-object-limit';
      path: string;
      method: Method;
      mediaType: string;
      propertyPath: readonly string[];
      keyword: BoundKeyword;
      before: number | null;
      after: number;
      evidenceLevel: 'static_tool';
    };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const delta = compareStrings(a[i]!, b[i]!);
    if (delta !== 0) return delta;
  }
  return a.length - b.length;
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

// Traverse ignored payloads too, bounding work and refusing non-JSON graphs.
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

function parseLimit(value: unknown): { ok: true; value: number | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return { ok: false };
  }
  return { ok: true, value: value === 0 ? 0 : value };
}

function hasUnsupportedSchemaKeyword(value: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(value, '$ref') || compositionKeywords.some((key) => Object.hasOwn(value, key))
  );
}

function collectObjectLimits(
  value: unknown,
  propertyPath: readonly string[],
  out: MediaLimits,
): boolean {
  if (!record(value)) return false;
  if (hasUnsupportedSchemaKeyword(value)) return false;

  const hasObjectShape =
    value.type === 'object' ||
    Object.hasOwn(value, 'properties') ||
    Object.hasOwn(value, 'minProperties') ||
    Object.hasOwn(value, 'maxProperties') ||
    Object.hasOwn(value, 'additionalProperties');

  if (!hasObjectShape) return true;

  if (
    value.type !== 'object' ||
    !only(value, [
      'type',
      'properties',
      'required',
      'additionalProperties',
      'minProperties',
      'maxProperties',
    ])
  ) {
    return false;
  }

  const minParsed = parseLimit(value.minProperties);
  const maxParsed = parseLimit(value.maxProperties);
  if (!minParsed.ok || !maxParsed.ok) return false;
  if (
    minParsed.value !== undefined &&
    maxParsed.value !== undefined &&
    minParsed.value > maxParsed.value
  ) {
    return false;
  }

  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return false;
    const seen = new Set<string>();
    for (const item of value.required) {
      if (typeof item !== 'string' || seen.has(item)) return false;
      seen.add(item);
    }
  }

  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return false;
  }

  out.set(JSON.stringify(propertyPath), {
    propertyPath,
    minProperties: minParsed.value,
    maxProperties: maxParsed.value,
  });

  if (value.properties !== undefined) {
    if (!record(value.properties)) return false;
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!collectObjectLimits(value.properties[name], [...propertyPath, name], out)) {
        return false;
      }
    }
  }

  return true;
}

function extractRequestContent(value: unknown): Map<string, MediaLimits> | null {
  if (!record(value)) return null;
  const mediaTypes = new Map<string, MediaLimits>();
  for (const key of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const canonical = key.toLowerCase();
    if (mediaTypes.has(canonical)) return null;
    const media = value[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return null;
    }
    const limits: MediaLimits = new Map();
    if (media.schema !== undefined) {
      if (hasUnsupportedSchemaKeyword(media.schema)) return null;
      if (!collectObjectLimits(media.schema, [], limits)) return null;
    }
    mediaTypes.set(canonical, limits);
  }
  return mediaTypes;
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
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      ) {
        return null;
      }
      let mediaTypes: Map<string, MediaLimits> | null = null;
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
        mediaTypes = extractRequestContent(requestBody.content);
        if (!mediaTypes) return null;
      }
      result.set(JSON.stringify([path, method]), { path, method, mediaTypes });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_OBJECT_LIMITS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Reports tighter inline minProperties/maxProperties bounds on shared request object schemas. */
export function compareOpenApiRequestObjectLimits(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_OBJECT_LIMITS_VERSION;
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
    const newOperation = newOperations.get(opKey);
    if (!newOperation || !oldOperation.mediaTypes || !newOperation.mediaTypes) continue;
    const sortedMediaTypes = [...oldOperation.mediaTypes.keys()].sort(compareStrings);
    for (const mediaType of sortedMediaTypes) {
      const oldLimits = oldOperation.mediaTypes.get(mediaType);
      const newLimits = newOperation.mediaTypes.get(mediaType);
      if (!oldLimits || !newLimits) continue;
      const sharedPaths: PropertyLimits[] = [];
      for (const [pathKey, oldEntry] of oldLimits) {
        if (newLimits.has(pathKey)) sharedPaths.push(oldEntry);
      }
      sharedPaths.sort((a, b) => comparePaths(a.propertyPath, b.propertyPath));
      for (const oldEntry of sharedPaths) {
        const pathKey = JSON.stringify(oldEntry.propertyPath);
        const newEntry = newLimits.get(pathKey)!;
        if (
          newEntry.minProperties !== undefined &&
          (oldEntry.minProperties === undefined || newEntry.minProperties > oldEntry.minProperties)
        ) {
          diagnostics.push({
            code: 'tightened-request-object-limit',
            path: oldOperation.path,
            method: oldOperation.method,
            mediaType,
            propertyPath: [...oldEntry.propertyPath],
            keyword: 'minProperties',
            before: oldEntry.minProperties ?? null,
            after: newEntry.minProperties,
            evidenceLevel: 'static_tool',
          });
        }
        if (
          newEntry.maxProperties !== undefined &&
          (oldEntry.maxProperties === undefined || newEntry.maxProperties < oldEntry.maxProperties)
        ) {
          diagnostics.push({
            code: 'tightened-request-object-limit',
            path: oldOperation.path,
            method: oldOperation.method,
            mediaType,
            propertyPath: [...oldEntry.propertyPath],
            keyword: 'maxProperties',
            before: oldEntry.maxProperties ?? null,
            after: newEntry.maxProperties,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_OBJECT_LIMITS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
