/** A narrow comparison of closed inline JSON response objects. */
export const OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Response = { path: string; method: Method; status: string; closed: boolean };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'relaxed-closed-response-object';
      path: string;
      method: Method;
      status: string;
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

function objectSchema(value: unknown): boolean | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties']) ||
    value.type !== 'object' ||
    (value.properties !== undefined && !record(value.properties)) ||
    (value.required !== undefined && !Array.isArray(value.required)) ||
    (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
  )
    return null;
  if (value.properties !== undefined) {
    const names = Object.keys(value.properties);
    for (const name of names) {
      const property = value.properties[name];
      if (
        !record(property) ||
        !only(property, ['type']) ||
        (property.type !== undefined && typeof property.type !== 'string')
      )
        return null;
    }
    if (
      (value.required as unknown[] | undefined)?.some(
        (name) => typeof name !== 'string' || !names.includes(name),
      )
    )
      return null;
  } else if ((value.required as unknown[] | undefined)?.length) {
    return null;
  }
  if (Array.isArray(value.required) && new Set(value.required).size !== value.required.length)
    return null;
  return value.additionalProperties === false;
}

function extract(value: unknown): Map<string, Response[]> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.0\.\d+$/.test(value.openapi) ||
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
        (operation.operationId !== undefined && typeof operation.operationId !== 'string') ||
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
        const jsonKeys = Object.keys(response.content).filter(
          (key) => key.toLowerCase() === 'application/json',
        );
        if (jsonKeys.length > 1) return null;
        for (const mediaType of Object.keys(response.content)) {
          const media = response.content[mediaType];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          if (mediaType.toLowerCase() !== 'application/json') continue;
          if (
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          )
            return null;
          // A missing schema or removed media entry has its own response/media finding.
          if (media.schema === undefined) continue;
          const closed = objectSchema(media.schema);
          if (closed === null) return null;
          responses.push({ path, method, status, closed });
        }
      }
      result.set(JSON.stringify([path, method]), responses);
    }
  }
  return result;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Reports when a retained inline JSON response object stops rejecting extra properties. */
export function compareOpenApiResponseExtraFields(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldResponses] of [...oldOperations].sort(([a], [b]) => compareStrings(a, b))) {
    const currentResponses = new Map(
      (newOperations.get(key) ?? []).map((response) => [response.status, response]),
    );
    for (const oldResponse of [...oldResponses].sort((a, b) =>
      compareStrings(a.status, b.status),
    )) {
      const current = currentResponses.get(oldResponse.status);
      if (oldResponse.closed && current && !current.closed)
        diagnostics.push({
          code: 'relaxed-closed-response-object',
          path: oldResponse.path,
          method: oldResponse.method,
          status: oldResponse.status,
          evidenceLevel: 'static_tool',
        });
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_EXTRA_FIELDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
