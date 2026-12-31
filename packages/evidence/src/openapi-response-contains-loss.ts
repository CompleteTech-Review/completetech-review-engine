/** A narrow comparison of contains-count guarantees on JSON response arrays. */
export const OPENAPI_RESPONSE_CONTAINS_LOSS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type CountRange = { minimum: number; maximum?: number; predicate: string };
type ArrayProperty = CountRange | 'none' | 'other' | null;
type Properties = Map<string, ArrayProperty>;
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, Properties | null | undefined>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'relaxed-response-contains-bound';
      path: string;
      method: Method;
      status: string;
      property: string;
      bound: 'minContains' | 'maxContains';
      before: number;
      after: number;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-response-contains-bound' | 'removed-response-contains';
      path: string;
      method: Method;
      status: string;
      property: string;
      bound: 'minContains' | 'maxContains';
      before: number;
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

function boundInput(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    // A predicate starts at document depth 11; allow its full depth plus one
    // level so stable() can classify an over-depth predicate as unsupported.
    if (++count > 20000 || depth > 24) throw new Error('invalid or oversized input');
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

function stable(value: unknown, depth = 0): string | null {
  if (depth > 12) return null;
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : null;
  if (Array.isArray(value)) {
    const children = value.map((item) => stable(item, depth + 1));
    return children.some((item) => item === null) ? null : `[${children.join(',')}]`;
  }
  if (!record(value) || Object.hasOwn(value, '$ref')) return null;
  if (
    ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentSchemas'].some((key) =>
      Object.hasOwn(value, key),
    )
  )
    return null;
  const entries: string[] = [];
  for (const key of Object.keys(value).sort(compareStrings)) {
    const item = stable(value[key], depth + 1);
    if (item === null) return null;
    entries.push(`${JSON.stringify(key)}:${item}`);
  }
  return `{${entries.join(',')}}`;
}

function extractArray(value: unknown): ArrayProperty {
  if (!record(value)) return null;
  if (
    Object.hasOwn(value, '$ref') ||
    ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentSchemas'].some((key) =>
      Object.hasOwn(value, key),
    )
  )
    return null;
  const relevant = ['contains', 'minContains', 'maxContains'].some((key) =>
    Object.hasOwn(value, key),
  );
  if (!relevant) return value.type === 'array' ? 'none' : 'other';
  if (value.type !== 'array' || !only(value, ['type', 'contains', 'minContains', 'maxContains']))
    return null;
  if (!Object.hasOwn(value, 'contains')) {
    return Object.hasOwn(value, 'minContains') || Object.hasOwn(value, 'maxContains')
      ? null
      : 'none';
  }
  if (!record(value.contains) && typeof value.contains !== 'boolean') return null;
  const predicate = stable(value.contains);
  if (predicate === null || predicate === 'null') return null;
  const minimum = value.minContains === undefined ? 1 : value.minContains;
  const maximum = value.maxContains;
  if (
    typeof minimum !== 'number' ||
    !Number.isSafeInteger(minimum) ||
    minimum < 0 ||
    (maximum !== undefined &&
      (typeof maximum !== 'number' || !Number.isSafeInteger(maximum) || maximum < 0)) ||
    (maximum !== undefined && minimum > maximum)
  )
    return null;
  return { minimum, ...(maximum === undefined ? {} : { maximum }), predicate };
}

function extractProperties(schema: unknown): Properties | null {
  if (!record(schema) || !only(schema, ['type', 'properties']) || schema.type !== 'object')
    return null;
  if (schema.properties === undefined) return new Map();
  if (!record(schema.properties)) return null;
  const result: Properties = new Map();
  for (const name of Object.keys(schema.properties).sort(compareStrings))
    result.set(name, extractArray(schema.properties[name]));
  return result;
}

function extractContent(value: unknown): Properties | null | undefined {
  if (value === undefined) return undefined;
  if (!record(value)) return null;
  let jsonSchema: unknown;
  let foundJson = false;
  const seen = new Set<string>();
  for (const mediaType of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
    const canonical = mediaType.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = value[mediaType];
    if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding'])) return null;
    if (canonical === 'application/json') {
      foundJson = true;
      jsonSchema = media.schema;
    }
  }
  return foundJson ? extractProperties(jsonSchema) : undefined;
}

function extractResponses(value: unknown): Map<string, Properties | null | undefined> | null {
  if (!record(value)) return null;
  const result = new Map<string, Properties | null | undefined>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (!record(response) || !only(response, ['description', 'content', 'headers', 'links']))
      return null;
    const content = extractContent(response.content);
    result.set(status, status.startsWith('2') ? content : undefined);
  }
  return result;
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, OperationResponses>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods])
    )
      return null;
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (!record(operation) || !only(operation, ['parameters', 'operationId', 'responses']))
        return null;
      const responses = extractResponses(operation.responses);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion: OPENAPI_RESPONSE_CONTAINS_LOSS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares contains-count guarantees on retained JSON response array properties. */
export function compareOpenApiResponseContainsLoss(before: unknown, after: unknown) {
  boundInput(before);
  boundInput(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const currentOperation = newOperations.get(key);
    if (!currentOperation) continue;
    for (const [status, oldProperties] of oldOperation.responses) {
      const currentProperties = currentOperation.responses.get(status);
      if (oldProperties === undefined || currentProperties === undefined) continue;
      if (oldProperties === null || currentProperties === null) return inconclusive();
      for (const [property, oldRange] of oldProperties) {
        if (!currentProperties.has(property)) continue;
        const currentRange = currentProperties.get(property);
        if (oldRange === null || currentRange === null || currentRange === undefined)
          return inconclusive();
        if (oldRange === 'other' && currentRange === 'other') continue;
        if (oldRange === 'other' || currentRange === 'other') return inconclusive();
        if (oldRange === 'none' || currentRange === 'none') {
          if (oldRange === 'none') continue;
          const identity = {
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            property,
          };
          if (oldRange.minimum > 0) {
            diagnostics.push({
              code: 'removed-response-contains',
              ...identity,
              bound: 'minContains',
              before: oldRange.minimum,
              evidenceLevel: 'static_tool',
            });
          }
          if (oldRange.maximum !== undefined) {
            diagnostics.push({
              code: 'removed-response-contains-bound',
              ...identity,
              bound: 'maxContains',
              before: oldRange.maximum,
              evidenceLevel: 'static_tool',
            });
          }
          continue;
        }
        if (oldRange.predicate !== currentRange.predicate) continue;
        const identity = { path: oldOperation.path, method: oldOperation.method, status, property };
        if (currentRange.minimum < oldRange.minimum) {
          diagnostics.push({
            code: 'relaxed-response-contains-bound',
            ...identity,
            bound: 'minContains',
            before: oldRange.minimum,
            after: currentRange.minimum,
            evidenceLevel: 'static_tool',
          });
        }
        if (oldRange.maximum !== undefined) {
          if (currentRange.maximum === undefined) {
            diagnostics.push({
              code: 'removed-response-contains-bound',
              ...identity,
              bound: 'maxContains',
              before: oldRange.maximum,
              evidenceLevel: 'static_tool',
            });
          } else if (currentRange.maximum > oldRange.maximum) {
            diagnostics.push({
              code: 'relaxed-response-contains-bound',
              ...identity,
              bound: 'maxContains',
              before: oldRange.maximum,
              after: currentRange.maximum,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_CONTAINS_LOSS_VERSION,
    status: 'complete' as const,
    diagnostics,
  };
}
