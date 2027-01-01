/** A narrow offline comparison of direct dependentRequired guarantees in inline OpenAPI 3.1 JSON responses. */
export const OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION = '1.0.0';
const MAX_DIAGNOSTICS = 1000;
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Schema = {
  properties: Set<string>;
  required: Set<string>;
  dependentRequired: Map<string, Set<string>>;
};
type Response = { path: string; method: Method; status: string; schema: Schema };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-dependent-required-response-property';
      path: string;
      method: Method;
      status: string;
      trigger: string;
      field: string;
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

function extractSchema(value: unknown): Schema | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'dependentRequired']) ||
    value.type !== 'object'
  )
    return null;
  if (value.properties !== undefined && !record(value.properties)) return null;
  const properties = value.properties ?? {};
  const propertyNames = Object.keys(properties);
  const propertySet = new Set(propertyNames);
  for (const name of propertyNames) {
    const property = properties[name];
    if (!record(property) || !only(property, ['type'])) return null;
    if (property.type !== undefined && typeof property.type !== 'string') return null;
  }

  if (value.required !== undefined && !Array.isArray(value.required)) return null;
  const requiredList = (value.required ?? []) as unknown[];
  const required = new Set<string>();
  for (const name of requiredList) {
    if (typeof name !== 'string' || required.has(name) || !propertySet.has(name)) return null;
    required.add(name);
  }

  if (value.dependentRequired !== undefined && !record(value.dependentRequired)) return null;
  const dependentRequiredRaw = value.dependentRequired ?? {};
  const dependentRequired = new Map<string, Set<string>>();
  for (const trigger of Object.keys(dependentRequiredRaw).sort(compareStrings)) {
    if (!propertySet.has(trigger)) return null;
    const companionsRaw = dependentRequiredRaw[trigger];
    if (!Array.isArray(companionsRaw)) return null;
    const companions = new Set<string>();
    for (const companion of companionsRaw) {
      if (typeof companion !== 'string' || companions.has(companion) || !propertySet.has(companion))
        return null;
      companions.add(companion);
    }
    dependentRequired.set(trigger, companions);
  }

  return { properties: propertySet, required, dependentRequired };
}

function extract(value: unknown, requireSchemaOnJsonMedia = false): Map<string, Response[]> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const result = new Map<string, Response[]>();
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
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128)) ||
        !record(operation.responses)
      )
        return null;
      const responses: Response[] = [];
      for (const status of Object.keys(operation.responses).sort(compareStrings)) {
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
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          )
            return null;
          if (media.schema === undefined) {
            if (requireSchemaOnJsonMedia) return null;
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

function inconclusiveResult(): {
  validatorVersion: typeof OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares direct dependentRequired pairs on retained object properties of explicit 2xx OpenAPI 3.1 JSON responses. */
export function compareOpenApiResponseDependentFields(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after, true);
  if (!oldOperations || !newOperations) return inconclusiveResult();

  const diagnostics: Extract<
    Diagnostic,
    { code: 'removed-dependent-required-response-property' }
  >[] = [];
  for (const [key, oldResponses] of oldOperations) {
    const newByStatus = new Map(
      (newOperations.get(key) ?? []).map((response) => [response.status, response]),
    );
    for (const oldResponse of oldResponses) {
      const current = newByStatus.get(oldResponse.status);
      if (!current) continue;
      for (const [trigger, oldCompanions] of oldResponse.schema.dependentRequired) {
        if (!current.schema.properties.has(trigger)) continue;
        const newCompanions = current.schema.dependentRequired.get(trigger);
        for (const field of [...oldCompanions].sort(compareStrings)) {
          if (newCompanions?.has(field)) continue;
          if (current.schema.required.has(field)) continue;
          if (diagnostics.length >= MAX_DIAGNOSTICS) return inconclusiveResult();
          diagnostics.push({
            code: 'removed-dependent-required-response-property',
            path: oldResponse.path,
            method: oldResponse.method,
            status: oldResponse.status,
            trigger,
            field,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      compareStrings(a.method, b.method) ||
      compareStrings(a.status, b.status) ||
      compareStrings(a.trigger, b.trigger) ||
      compareStrings(a.field, b.field),
  );

  return {
    validatorVersion: OPENAPI_RESPONSE_DEPENDENT_FIELDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
