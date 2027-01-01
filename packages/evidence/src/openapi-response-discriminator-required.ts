/** A narrow offline comparison of requiredness for retained inline JSON response discriminators. */
export const OPENAPI_RESPONSE_DISCRIMINATOR_REQUIRED_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Schema = { properties: Set<string>; required: Set<string>; propertyName: string };
type Response = { path: string; method: Method; status: string; schema: Schema };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'optionalized-response-discriminator';
      path: string;
      method: Method;
      status: string;
      property: string;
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

function extractSchema(value: unknown): Schema | null | undefined {
  if (record(value) && !Object.hasOwn(value, 'discriminator')) {
    // Ordinary inline object schemas are outside this discriminator-only comparison.
    if (value.type === 'object' && only(value, ['type', 'properties', 'required']))
      return undefined;
    return null;
  }
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'discriminator']) ||
    value.type !== 'object' ||
    !record(value.properties) ||
    !record(value.discriminator) ||
    !only(value.discriminator, ['propertyName', 'mapping']) ||
    typeof value.discriminator.propertyName !== 'string' ||
    value.discriminator.propertyName.length === 0
  )
    return null;
  if (value.discriminator.mapping !== undefined) {
    if (!record(value.discriminator.mapping)) return null;
    for (const target of Object.values(value.discriminator.mapping))
      if (typeof target !== 'string') return null;
  }
  if (value.required !== undefined && !Array.isArray(value.required)) return null;
  const requiredList = (value.required ?? []) as unknown[];
  if (requiredList.some((name) => typeof name !== 'string')) return null;
  const required = requiredList as string[];
  const propertyNames = Object.keys(value.properties);
  const propertyName = value.discriminator.propertyName;
  if (
    new Set(required).size !== required.length ||
    required.some((name) => !propertyNames.includes(name)) ||
    !propertyNames.includes(propertyName)
  )
    return null;
  for (const name of propertyNames) {
    const property = value.properties[name];
    if (!record(property) || !only(property, ['type'])) return null;
    if (property.type !== undefined && typeof property.type !== 'string') return null;
  }
  return { properties: new Set(propertyNames), required: new Set(required), propertyName };
}

function extract(value: unknown): Map<string, Response[]> | null {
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
        let jsonSeen = false;
        for (const mediaType of Object.keys(response.content)) {
          const media = response.content[mediaType];
          if (!record(media) || !only(media, ['schema', 'example', 'examples', 'encoding']))
            return null;
          if (mediaType.toLowerCase() !== 'application/json') continue;
          if (jsonSeen) return null;
          jsonSeen = true;
          if (
            (media.schema !== undefined && !record(media.schema)) ||
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          )
            return null;
          if (media.schema === undefined) continue;
          const schema = extractSchema(media.schema);
          if (schema === null) return null;
          if (schema !== undefined) responses.push({ path, method, status, schema });
        }
      }
      result.set(JSON.stringify([path, method]), responses);
    }
  }
  return result;
}

/** Reports a retained discriminator property that is no longer required. */
export function compareOpenApiResponseDiscriminatorRequired(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_DISCRIMINATOR_REQUIRED_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  const version = OPENAPI_RESPONSE_DISCRIMINATOR_REQUIRED_VERSION;
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: version,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldResponses] of oldOperations) {
    const newByStatus = new Map((newOperations.get(key) ?? []).map((item) => [item.status, item]));
    for (const oldResponse of oldResponses) {
      const current = newByStatus.get(oldResponse.status);
      if (!current) continue;
      if (current.schema.propertyName !== oldResponse.schema.propertyName)
        return {
          validatorVersion: version,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      const property = oldResponse.schema.propertyName;
      if (!current.schema.properties.has(property))
        return {
          validatorVersion: version,
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
        };
      if (oldResponse.schema.required.has(property) && !current.schema.required.has(property))
        diagnostics.push({
          code: 'optionalized-response-discriminator',
          path: oldResponse.path,
          method: oldResponse.method,
          status: oldResponse.status,
          property,
          evidenceLevel: 'static_tool',
        });
    }
  }
  return { validatorVersion: version, status: 'complete', diagnostics };
}
