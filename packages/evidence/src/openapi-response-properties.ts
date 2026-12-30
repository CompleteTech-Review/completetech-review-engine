/** A narrow offline comparison of required properties in inline JSON responses. */
export const OPENAPI_RESPONSE_PROPERTIES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Schema = { properties: Set<string>; required: Set<string> };
type Response = { path: string; method: Method; status: string; schema: Schema };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-required-response-property';
      path: string;
      method: Method;
      status: string;
      field: string;
      evidenceLevel: 'static_tool';
    };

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

function extractSchema(value: unknown): Schema | null {
  if (!record(value) || !only(value, ['type', 'properties', 'required']) || value.type !== 'object')
    return null;
  if (value.properties !== undefined && !record(value.properties)) return null;
  const properties = value.properties ?? {};
  const propertyNames = Object.keys(properties);
  for (const name of propertyNames) {
    if (!record(properties[name]) || !only(properties[name] as Record<string, unknown>, ['type']))
      return null;
    const propertyType = (properties[name] as Record<string, unknown>).type;
    if (propertyType !== undefined && typeof propertyType !== 'string') return null;
  }
  if (value.required !== undefined && !Array.isArray(value.required)) return null;
  const requiredList = (value.required ?? []) as unknown[];
  if (requiredList.some((name) => typeof name !== 'string')) return null;
  const required = requiredList as string[];
  if (
    new Set(required).size !== required.length ||
    required.some((name) => !propertyNames.includes(name))
  )
    return null;
  return { properties: new Set(propertyNames), required: new Set(required) };
}

function extract(value: unknown, missingSchemaIsEmpty = false): Map<string, Response[]> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Response[]>();
  for (const path of Object.keys(value.paths).sort()) {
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
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128)) ||
        !record(operation.responses)
      )
        return null;
      const responses: Response[] = [];
      for (const status of Object.keys(operation.responses).sort()) {
        if (!/^[1-5][0-9]{2}$/.test(status)) return null;
        const response = operation.responses[status];
        if (
          !record(response) ||
          !only(response, ['description', 'content', 'headers', 'links']) ||
          (response.description !== undefined && typeof response.description !== 'string') ||
          (response.headers !== undefined && !record(response.headers)) ||
          (response.links !== undefined && !record(response.links)) ||
          (response.content !== undefined && !record(response.content))
        )
          return null;
        if (!status.startsWith('2') || response.content === undefined) continue;
        let hasJsonMediaType = false;
        for (const mediaType of Object.keys(response.content)) {
          const media = response.content[mediaType];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          if (mediaType.toLowerCase() !== 'application/json') continue;
          if (hasJsonMediaType) return null;
          hasJsonMediaType = true;
          if (
            (media.schema !== undefined && !record(media.schema)) ||
            (media.example !== undefined &&
              !record(media.example) &&
              !Array.isArray(media.example)) ||
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          )
            return null;
          if (media.schema === undefined) {
            if (missingSchemaIsEmpty)
              responses.push({
                path,
                method,
                status,
                schema: { properties: new Set(), required: new Set() },
              });
            continue;
          }
          const schema = extractSchema(media.schema);
          if (!schema) return null;
          responses.push({ path, method, status, schema });
        }
      }
      result.set(JSON.stringify([path, method]), responses);
    }
  }
  return result;
}

/** Compares formerly required fields on retained explicit 2xx JSON responses. */
export function compareOpenApiResponseProperties(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_PROPERTIES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after, true);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_PROPERTIES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldResponses] of oldOperations) {
    const newByStatus = new Map(
      (newOperations.get(key) ?? []).map((response) => [response.status, response]),
    );
    for (const oldResponse of oldResponses) {
      const current = newByStatus.get(oldResponse.status);
      if (!current) continue;
      for (const field of [...oldResponse.schema.required].sort()) {
        if (!current.schema.properties.has(field) || !current.schema.required.has(field))
          diagnostics.push({
            code: 'removed-required-response-property',
            path: oldResponse.path,
            method: oldResponse.method,
            status: oldResponse.status,
            field,
            evidenceLevel: 'static_tool',
          });
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_PROPERTIES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
