/** A narrow offline comparison of conditional required fields on inline OpenAPI 3.1 JSON success responses. */
export const OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];

type Clause = {
  discriminator: string;
  tags: ReadonlySet<string>;
  required: readonly string[];
};

type ParsedSchema = {
  properties: Map<string, { type?: string; tags?: readonly string[] }>;
  required: ReadonlySet<string>;
  clauses: readonly Clause[];
  discriminator: string | null;
  tags: ReadonlySet<string> | null;
};

type JsonResponse = {
  path: string;
  method: Method;
  status: string;
  mediaType: string;
  schema: ParsedSchema | null;
};

type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'lost-conditional-response-field';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      discriminator: string;
      tag: string;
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

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(v: unknown, depth: number): void {
    if (++count > 20000 || depth > 20) throw new Error('invalid or oversized input');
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

function uniqueStringArray(value: unknown, allowEmpty: boolean): readonly string[] | null {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) return null;
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || seen.has(item)) return null;
    seen.add(item);
  }
  return [...seen].sort(compareStrings);
}

function extractStringTags(value: Record<string, unknown>): readonly string[] | null {
  const hasEnum = Object.hasOwn(value, 'enum');
  const hasConst = Object.hasOwn(value, 'const');
  if (hasEnum && hasConst) return null;
  if (hasConst) {
    if (typeof value.const !== 'string') return null;
    return [value.const];
  }
  if (hasEnum) return uniqueStringArray(value.enum, false);
  return null;
}

function extractProperty(value: unknown): { type?: string; tags?: readonly string[] } | null {
  if (!record(value) || !only(value, ['type', 'enum', 'const'])) return null;
  if (value.type !== undefined && typeof value.type !== 'string') return null;
  const hasEnum = Object.hasOwn(value, 'enum');
  const hasConst = Object.hasOwn(value, 'const');
  if (hasEnum || hasConst) {
    if (value.type !== undefined && value.type !== 'string') return null;
    const tags = extractStringTags(value);
    if (!tags) return null;
    return value.type !== undefined ? { type: value.type, tags } : { tags };
  }
  return value.type !== undefined ? { type: value.type } : {};
}

function extractClause(
  value: Record<string, unknown>,
  propertyNames: ReadonlySet<string>,
): Clause | null {
  if (!record(value.if) || !record(value.then)) return null;
  if (!only(value.if, ['properties', 'required'])) return null;
  if (!record(value.if.properties)) return null;
  const conditionKeys = Object.keys(value.if.properties);
  if (conditionKeys.length !== 1) return null;
  const discriminator = conditionKeys[0]!;
  if (!propertyNames.has(discriminator)) return null;
  if (value.if.required !== undefined) {
    const ifRequired = uniqueStringArray(value.if.required, false);
    if (!ifRequired || ifRequired.length !== 1 || ifRequired[0] !== discriminator) return null;
  }
  const conditionSchema = value.if.properties[discriminator];
  if (!record(conditionSchema) || !only(conditionSchema, ['type', 'const', 'enum'])) return null;
  if (conditionSchema.type !== undefined && conditionSchema.type !== 'string') return null;
  const tags = extractStringTags(conditionSchema);
  if (!tags) return null;

  if (!only(value.then, ['required'])) return null;
  const thenRequired = uniqueStringArray(value.then.required, false);
  if (!thenRequired || thenRequired.some((name) => !propertyNames.has(name))) return null;

  return { discriminator, tags: new Set(tags), required: thenRequired };
}

function extractSchema(value: unknown): ParsedSchema | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties', 'allOf', 'if', 'then'])
  ) {
    return null;
  }
  if (value.type !== 'object' || !record(value.properties)) return null;
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return null;
  }
  const properties = new Map<string, { type?: string; tags?: readonly string[] }>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    const prop = extractProperty(value.properties[name]);
    if (!prop) return null;
    properties.set(name, prop);
  }
  const propertyNames = new Set(properties.keys());

  let requiredList: readonly string[] = [];
  if (value.required !== undefined) {
    const parsed = uniqueStringArray(value.required, true);
    if (!parsed || parsed.some((name) => !propertyNames.has(name))) return null;
    requiredList = parsed;
  }
  const required = new Set(requiredList);

  const clauses: Clause[] = [];
  const hasTopIf = Object.hasOwn(value, 'if');
  const hasTopThen = Object.hasOwn(value, 'then');
  if (hasTopIf !== hasTopThen) return null;
  if (hasTopIf && hasTopThen) {
    const clause = extractClause({ if: value.if, then: value.then }, propertyNames);
    if (!clause) return null;
    clauses.push(clause);
  }

  if (value.allOf !== undefined) {
    if (!Array.isArray(value.allOf)) return null;
    for (const entry of value.allOf) {
      if (!record(entry) || !only(entry, ['if', 'then'])) return null;
      if (!Object.hasOwn(entry, 'if') || !Object.hasOwn(entry, 'then')) return null;
      const clause = extractClause(entry, propertyNames);
      if (!clause) return null;
      clauses.push(clause);
    }
  }

  let discriminator: string | null = null;
  let tags: ReadonlySet<string> | null = null;
  if (clauses.length > 0) {
    discriminator = clauses[0]!.discriminator;
    if (clauses.some((clause) => clause.discriminator !== discriminator)) return null;
    const discProp = properties.get(discriminator);
    if (!discProp || discProp.type !== 'string' || !discProp.tags || !required.has(discriminator)) {
      return null;
    }
    tags = new Set(discProp.tags);
    for (const clause of clauses) {
      for (const tag of clause.tags) {
        if (!tags.has(tag)) return null;
      }
    }
  }

  return { properties, required, clauses, discriminator, tags };
}

function isJsonMediaType(canonical: string): boolean {
  return (
    canonical === 'application/json' ||
    (canonical.startsWith('application/') && canonical.endsWith('+json'))
  );
}

function responseKey(path: string, method: Method, status: string, mediaType: string): string {
  return JSON.stringify([path, method, status, mediaType]);
}

function extract(value: unknown): Map<string, JsonResponse> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.1\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const result = new Map<string, JsonResponse>();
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
        !only(operation, ['parameters', 'operationId', 'responses']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128)) ||
        !record(operation.responses)
      ) {
        return null;
      }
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
        ) {
          return null;
        }
        if (response.content === undefined) continue;
        const seenMedia = new Set<string>();
        for (const mediaType of Object.keys(response.content).sort(compareStrings)) {
          if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType)) return null;
          const canonical = mediaType.toLowerCase();
          if (seenMedia.has(canonical)) return null;
          seenMedia.add(canonical);
          const media = response.content[mediaType];
          if (
            !record(media) ||
            !only(media, ['schema', 'example', 'examples', 'encoding']) ||
            (media.schema !== undefined && !record(media.schema)) ||
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          ) {
            return null;
          }
          if (!status.startsWith('2') || !isJsonMediaType(canonical)) continue;
          if (media.schema === undefined) {
            result.set(responseKey(path, method, status, canonical), {
              path,
              method,
              status,
              mediaType: canonical,
              schema: null,
            });
            continue;
          }
          const schema = extractSchema(media.schema);
          if (!schema) return null;
          result.set(responseKey(path, method, status, canonical), {
            path,
            method,
            status,
            mediaType: canonical,
            schema,
          });
        }
      }
    }
  }
  return result;
}

function requiredForTag(schema: ParsedSchema, tag: string): Set<string> {
  const fields = new Set(schema.required);
  for (const clause of schema.clauses) {
    if (clause.tags.has(tag)) {
      for (const name of clause.required) fields.add(name);
    }
  }
  return fields;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Compares conditional required fields for shared discriminator tags on retained OpenAPI 3.1 2xx JSON responses. */
export function compareOpenApiResponseConditionalFields(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldResponses = extract(before);
  const newResponses = extract(after);
  if (!oldResponses || !newResponses) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const [key, oldResponse] of oldResponses) {
    const oldSchema = oldResponse.schema;
    if (!oldSchema || oldSchema.discriminator === null || oldSchema.tags === null) continue;
    const newResponse = newResponses.get(key);
    if (!newResponse) continue;
    const newSchema = newResponse.schema;
    if (!newSchema) return inconclusive();

    const discriminator = oldSchema.discriminator;
    if (newSchema.discriminator !== null && newSchema.discriminator !== discriminator) {
      return inconclusive();
    }
    const newDiscProp = newSchema.properties.get(discriminator);
    if (
      !newDiscProp ||
      newDiscProp.type !== 'string' ||
      !newDiscProp.tags ||
      !newSchema.required.has(discriminator)
    ) {
      return inconclusive();
    }
    const newTags = new Set(newDiscProp.tags);
    const sharedTags = [...oldSchema.tags].filter((tag) => newTags.has(tag)).sort(compareStrings);
    for (const tag of sharedTags) {
      const beforeRequired = requiredForTag(oldSchema, tag);
      const afterRequired = requiredForTag(newSchema, tag);
      for (const field of [...beforeRequired].sort(compareStrings)) {
        if (!afterRequired.has(field)) {
          diagnostics.push({
            code: 'lost-conditional-response-field',
            path: oldResponse.path,
            method: oldResponse.method,
            status: oldResponse.status,
            mediaType: oldResponse.mediaType,
            discriminator,
            tag,
            field,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  return {
    validatorVersion: OPENAPI_RESPONSE_CONDITIONAL_FIELDS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
