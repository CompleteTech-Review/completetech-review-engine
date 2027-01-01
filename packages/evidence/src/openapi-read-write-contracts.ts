/** Offline comparison of retained inline OpenAPI 3.0 JSON object properties. */
export const OPENAPI_READ_WRITE_CONTRACTS_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Flags = { readOnly: boolean; writeOnly: boolean };
type Operation = {
  path: string;
  method: Method;
  request: Map<string, Flags> | null;
  responses: Map<string, Map<string, Flags> | null> | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'request-property-became-read-only';
      path: string;
      method: Method;
      property: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'response-property-became-write-only';
      path: string;
      method: Method;
      status: string;
      property: string;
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
    if (keys.length > 1000 || (Array.isArray(v) && (v.length > 1000 || keys.length !== v.length))) {
      throw new Error('invalid or oversized input');
    }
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

function hasUnsupportedSchema(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnsupportedSchema);
  if (!record(value)) return false;
  if (['$ref', 'allOf', 'oneOf', 'anyOf', 'not'].some((key) => Object.hasOwn(value, key))) {
    return true;
  }
  return Object.values(value).some(hasUnsupportedSchema);
}

function properties(value: unknown): Map<string, Flags> | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['type', 'properties']) || value.type !== 'object')
    return undefined;
  if (value.properties === undefined) return new Map();
  if (!record(value.properties)) return undefined;
  const result = new Map<string, Flags>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const schema = value.properties[name];
    if (!record(schema)) return undefined;
    if (hasUnsupportedSchema(schema)) return undefined;
    if (
      (schema.readOnly !== undefined && typeof schema.readOnly !== 'boolean') ||
      (schema.writeOnly !== undefined && typeof schema.writeOnly !== 'boolean')
    ) {
      return undefined;
    }
    const flags = { readOnly: schema.readOnly === true, writeOnly: schema.writeOnly === true };
    if (flags.readOnly && flags.writeOnly) return undefined;
    result.set(name, flags);
  }
  return result;
}

function requestProperties(value: unknown): Map<string, Flags> | null | undefined {
  if (value === undefined) return null;
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  return properties(media.schema);
}

function responseProperties(
  value: unknown,
): Map<string, Map<string, Flags> | null> | null | undefined {
  if (value === undefined) return null;
  if (!record(value)) return undefined;
  const result = new Map<string, Map<string, Flags> | null>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    if (!/^[1-5][0-9]{2}$/.test(status)) return undefined;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content']) ||
      (response.description !== undefined && typeof response.description !== 'string')
    )
      return undefined;
    if (response.content === undefined) {
      result.set(status, null);
      continue;
    }
    if (!record(response.content)) return undefined;
    for (const mediaType of Object.keys(response.content)) {
      if (mediaType.toLowerCase() !== 'application/json') continue;
      if (
        Object.keys(response.content).filter((key) => key.toLowerCase() === 'application/json')
          .length > 1
      )
        return undefined;
      const media = response.content[mediaType];
      if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
        return undefined;
      const found = properties(media.schema);
      if (found === undefined) return undefined;
      result.set(status, found);
      break;
    }
    if (!result.has(status)) result.set(status, null);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.0\.\d+$/.test(value.openapi) ||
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
        !only(op, ['parameters', 'operationId', 'requestBody', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const request = requestProperties(op.requestBody);
      const responses = responseProperties(op.responses);
      if (request === undefined || responses === undefined) return null;
      result.set(JSON.stringify([path, method]), { path, method, request, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_READ_WRITE_CONTRACTS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_READ_WRITE_CONTRACTS_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compare read/write declarations for matching inline JSON object properties in OpenAPI 3.0. */
export function compareOpenApiReadWriteContracts(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_READ_WRITE_CONTRACTS_VERSION;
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
    const current = newOperations.get(key);
    if (!current) continue;
    if (oldOperation.request && current.request) {
      for (const name of [...oldOperation.request.keys()].sort(compareStrings)) {
        const oldFlags = oldOperation.request.get(name)!;
        const newFlags = current.request.get(name);
        if (newFlags && !oldFlags.readOnly && newFlags.readOnly) {
          diagnostics.push({
            code: 'request-property-became-read-only',
            path: current.path,
            method: current.method,
            property: name,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
    if (oldOperation.responses && current.responses) {
      for (const status of [...oldOperation.responses.keys()].sort(compareStrings)) {
        const oldProperties = oldOperation.responses.get(status);
        const newProperties = current.responses.get(status);
        if (!oldProperties || !newProperties) continue;
        for (const name of [...oldProperties.keys()].sort(compareStrings)) {
          const oldFlags = oldProperties.get(name)!;
          const newFlags = newProperties.get(name);
          if (newFlags && !oldFlags.writeOnly && newFlags.writeOnly) {
            diagnostics.push({
              code: 'response-property-became-write-only',
              path: current.path,
              method: current.method,
              status,
              property: name,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_READ_WRITE_CONTRACTS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
