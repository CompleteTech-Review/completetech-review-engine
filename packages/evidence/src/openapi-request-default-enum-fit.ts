/** Compares retained request body defaults against changed inline enums on explicit schemas. */
export const OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const compositionKeywords = ['oneOf', 'anyOf', 'allOf', 'not'] as const;
const jsonTypes = ['array', 'boolean', 'integer', 'number', 'object', 'string', 'null'] as const;

type Method = (typeof methods)[number];
type JsonType = (typeof jsonTypes)[number];

type SchemaNode = {
  propertyPath: readonly string[];
  location: string;
  types: readonly JsonType[] | null;
  nullable: boolean;
  enumValues: readonly unknown[] | null;
  hasDefault: boolean;
  defaultValue: unknown;
};

type Operation = {
  path: string;
  method: Method;
  mediaSchemas: Map<string, Map<string, SchemaNode>>;
};

type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'retained-request-default-excluded-by-enum';
      path: string;
      method: Method;
      mediaType: string;
      propertyPath: readonly string[];
      beforeLocation: string;
      afterLocation: string;
      evidenceLevel: 'static_tool';
    };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function escapePointerSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function appendPointer(base: string, segment: string): string {
  return `${base}/${escapePointerSegment(segment)}`;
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

// Strict JSON value equality: keeps null, false, 0, 'null', 'false', '0' and '' distinct.
function sameJsonValue(a: unknown, b: unknown): boolean {
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (typeof a !== 'object') return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJsonValue(item, b[index]));
  }
  if (!record(a) || !record(b)) return false;
  const aKeys = Object.keys(a).sort(compareStrings);
  const bKeys = Object.keys(b).sort(compareStrings);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key, index) => key === bKeys[index] && sameJsonValue(a[key], b[key]));
}

function parseTypes(
  rawType: unknown,
  allowTypeArray: boolean,
): { ok: true; types: readonly JsonType[] | null } | { ok: false } {
  if (rawType === undefined) return { ok: true, types: null };
  if (typeof rawType === 'string') {
    if (!(jsonTypes as readonly string[]).includes(rawType)) return { ok: false };
    return { ok: true, types: [rawType as JsonType] };
  }
  if (!allowTypeArray || !Array.isArray(rawType) || rawType.length === 0) return { ok: false };
  const seen = new Set<JsonType>();
  for (const item of rawType) {
    if (typeof item !== 'string' || !(jsonTypes as readonly string[]).includes(item)) {
      return { ok: false };
    }
    const cast = item as JsonType;
    if (seen.has(cast)) return { ok: false };
    seen.add(cast);
  }
  return { ok: true, types: [...seen].sort(compareStrings) };
}

function matchesSingleType(value: unknown, type: JsonType): boolean {
  switch (type) {
    case 'null':
      return value === null;
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'array':
      return Array.isArray(value);
    case 'object':
      return record(value);
  }
}

function isDefaultAdmitted(node: SchemaNode): boolean {
  if (!node.hasDefault || !node.enumValues) return false;
  if (!node.enumValues.some((item) => sameJsonValue(item, node.defaultValue))) return false;
  if (node.types === null) return true;
  if (node.nullable && node.defaultValue === null) return true;
  return node.types.some((type) => matchesSingleType(node.defaultValue, type));
}

function collectSchemaNodes(
  schema: unknown,
  propertyPath: readonly string[],
  location: string,
  allowTypeArray: boolean,
  out: Map<string, SchemaNode>,
): boolean {
  if (!record(schema)) return false;
  if (Object.hasOwn(schema, '$ref') || compositionKeywords.some((k) => Object.hasOwn(schema, k))) {
    return false;
  }
  if (
    !only(schema, [
      'type',
      'properties',
      'required',
      'additionalProperties',
      'nullable',
      'enum',
      'default',
      'description',
      'title',
    ])
  ) {
    return false;
  }
  const parsedTypes = parseTypes(schema.type, allowTypeArray);
  if (!parsedTypes.ok) return false;
  if (schema.nullable !== undefined && typeof schema.nullable !== 'boolean') return false;
  if (schema.description !== undefined && typeof schema.description !== 'string') return false;
  if (schema.title !== undefined && typeof schema.title !== 'string') return false;
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) return false;
    const seenRequired = new Set<string>();
    for (const item of schema.required) {
      if (typeof item !== 'string' || seenRequired.has(item)) return false;
      seenRequired.add(item);
    }
  }
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== 'boolean'
  ) {
    return false;
  }

  let enumValues: readonly unknown[] | null = null;
  if (Object.hasOwn(schema, 'enum')) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) return false;
    const seen: unknown[] = [];
    for (const item of schema.enum) {
      if (seen.some((existing) => sameJsonValue(existing, item))) return false;
      seen.push(item);
    }
    enumValues = seen;
  }

  const hasDefault = Object.hasOwn(schema, 'default');
  if (enumValues !== null || hasDefault) {
    out.set(JSON.stringify(propertyPath), {
      propertyPath,
      location,
      types: parsedTypes.types,
      nullable: schema.nullable === true,
      enumValues,
      hasDefault,
      defaultValue: hasDefault ? schema.default : undefined,
    });
  }

  if (Object.hasOwn(schema, 'properties')) {
    if (!record(schema.properties)) return false;
    const propertiesLocation = appendPointer(location, 'properties');
    for (const name of Object.keys(schema.properties).sort(compareStrings)) {
      const ok = collectSchemaNodes(
        schema.properties[name],
        [...propertyPath, name],
        appendPointer(propertiesLocation, name),
        allowTypeArray,
        out,
      );
      if (!ok) return false;
    }
  }

  return true;
}

function extractRequestContent(
  content: unknown,
  contentLocation: string,
  allowTypeArray: boolean,
): Map<string, Map<string, SchemaNode>> | null {
  if (!record(content)) return null;
  const result = new Map<string, Map<string, SchemaNode>>();
  for (const rawMediaType of Object.keys(content).sort(compareStrings)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(rawMediaType)) return null;
    const canonical = rawMediaType.toLowerCase();
    if (result.has(canonical)) return null;
    const media = content[rawMediaType];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return null;
    }
    const nodes = new Map<string, SchemaNode>();
    if (media.schema !== undefined) {
      const schemaLocation = appendPointer(appendPointer(contentLocation, rawMediaType), 'schema');
      if (!collectSchemaNodes(media.schema, [], schemaLocation, allowTypeArray, nodes)) {
        return null;
      }
    }
    result.set(canonical, nodes);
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
  ) {
    return null;
  }
  const allowTypeArray = value.openapi.startsWith('3.1.');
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
    const pathLocation = appendPointer('/paths', path);
    for (const method of methods) {
      if (!Object.hasOwn(item, method)) continue;
      const operation = item[method];
      if (
        !record(operation) ||
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      ) {
        return null;
      }
      let mediaSchemas = new Map<string, Map<string, SchemaNode>>();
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
        const contentLocation = appendPointer(
          appendPointer(appendPointer(pathLocation, method), 'requestBody'),
          'content',
        );
        const extracted = extractRequestContent(
          requestBody.content,
          contentLocation,
          allowTypeArray,
        );
        if (!extracted) return null;
        mediaSchemas = extracted;
      }
      result.set(JSON.stringify([path, method]), { path, method, mediaSchemas });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Reports retained request defaults that become excluded by a changed inline enum. */
export function compareOpenApiRequestDefaultEnumFit(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION;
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
    if (!newOperation) continue;
    const mediaTypes = [...oldOperation.mediaSchemas.keys()].sort(compareStrings);
    for (const mediaType of mediaTypes) {
      const oldNodes = oldOperation.mediaSchemas.get(mediaType);
      const newNodes = newOperation.mediaSchemas.get(mediaType);
      if (!oldNodes || !newNodes) continue;
      for (const [nodeKey, oldNode] of oldNodes) {
        const newNode = newNodes.get(nodeKey);
        if (!newNode) continue;
        // Require an admitted baseline default and an explicit enum on both sides.
        if (!isDefaultAdmitted(oldNode) || !newNode.enumValues) continue;
        // Distinguish removal or repair of a default from retention of an excluded value.
        if (!newNode.hasDefault || !sameJsonValue(oldNode.defaultValue, newNode.defaultValue)) {
          continue;
        }
        if (newNode.enumValues.some((item) => sameJsonValue(item, newNode.defaultValue))) {
          continue;
        }
        diagnostics.push({
          code: 'retained-request-default-excluded-by-enum',
          path: oldOperation.path,
          method: oldOperation.method,
          mediaType,
          propertyPath: oldNode.propertyPath,
          beforeLocation: oldNode.location,
          afterLocation: newNode.location,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  return {
    validatorVersion: OPENAPI_REQUEST_DEFAULT_ENUM_FIT_VERSION,
    status: 'complete',
    diagnostics,
  };
}
