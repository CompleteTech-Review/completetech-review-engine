/** A narrow comparison of OpenAPI 3.1 JSON request properties restricted to a scalar constant. */
export const OPENAPI_REQUEST_CONST_NARROWING_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const primitiveTypes = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const compositionKeywords = ['oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else'] as const;

type Method = (typeof methods)[number];
type PrimitiveType = (typeof primitiveTypes)[number];

type ScalarValue =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'null'; value: null };

type PropertyDomain =
  | { kind: 'singleton'; value: ScalarValue }
  | { kind: 'enum'; values: ReadonlyMap<string, ScalarValue> }
  | { kind: 'primitive'; types: ReadonlySet<PrimitiveType> };

type MediaMap = Map<string, Map<string, PropertyDomain>>;
type Operation = { path: string; method: Method; media: MediaMap };

type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'request-property-const-narrowed';
      path: string;
      method: Method;
      mediaType: string;
      property: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'request-property-const-changed';
      path: string;
      method: Method;
      mediaType: string;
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

// Traverse even ignored/unsupported data, bounding work and refusing non-JSON graphs.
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

function toScalar(value: unknown): ScalarValue | null {
  if (typeof value === 'string') return { kind: 'string', value };
  if (typeof value === 'boolean') return { kind: 'boolean', value };
  if (value === null) return { kind: 'null', value: null };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { kind: 'number', value: value === 0 ? 0 : value };
  }
  return null;
}

function scalarKey(scalar: ScalarValue): string {
  switch (scalar.kind) {
    case 'string':
      return `string:${JSON.stringify(scalar.value)}`;
    case 'number':
      return `number:${scalar.value === 0 ? '0' : String(scalar.value)}`;
    case 'boolean':
      return `boolean:${scalar.value ? 'true' : 'false'}`;
    case 'null':
      return 'null:null';
  }
}

function isPrimitiveType(value: unknown): value is PrimitiveType {
  return typeof value === 'string' && (primitiveTypes as readonly string[]).includes(value);
}

function parseTypes(value: unknown): ReadonlySet<PrimitiveType> | null {
  if (typeof value === 'string') {
    if (!isPrimitiveType(value)) return null;
    return new Set([value]);
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const types = new Set<PrimitiveType>();
  for (const item of value) {
    if (!isPrimitiveType(item) || types.has(item)) return null;
    types.add(item);
  }
  return types;
}

function matchesAnyType(scalar: ScalarValue, types: ReadonlySet<PrimitiveType>): boolean {
  for (const typeName of types) {
    if (typeName === 'string' && scalar.kind === 'string') return true;
    if (typeName === 'boolean' && scalar.kind === 'boolean') return true;
    if (typeName === 'null' && scalar.kind === 'null') return true;
    if (typeName === 'number' && scalar.kind === 'number') return true;
    if (typeName === 'integer' && scalar.kind === 'number' && Number.isInteger(scalar.value)) {
      return true;
    }
  }
  return false;
}

function parsePropertyDomain(value: unknown): PropertyDomain | null {
  if (!record(value)) return null;
  if (Object.hasOwn(value, '$ref') || compositionKeywords.some((k) => Object.hasOwn(value, k))) {
    return null;
  }
  if (!only(value, ['type', 'const', 'enum'])) return null;
  const hasType = Object.hasOwn(value, 'type');
  const hasConst = Object.hasOwn(value, 'const');
  const hasEnum = Object.hasOwn(value, 'enum');
  if (hasConst && hasEnum) return null;

  let types: ReadonlySet<PrimitiveType> | null = null;
  if (hasType) {
    types = parseTypes(value.type);
    if (!types) return null;
  }

  if (hasConst) {
    const scalar = toScalar(value.const);
    if (!scalar) return null;
    if (types && !matchesAnyType(scalar, types)) return null;
    return { kind: 'singleton', value: scalar };
  }

  if (hasEnum) {
    if (!Array.isArray(value.enum) || value.enum.length === 0) return null;
    const values = new Map<string, ScalarValue>();
    for (const item of value.enum) {
      const scalar = toScalar(item);
      if (!scalar) return null;
      if (types && !matchesAnyType(scalar, types)) return null;
      const key = scalarKey(scalar);
      if (values.has(key)) return null;
      values.set(key, scalar);
    }
    if (values.size === 1) {
      const [onlyValue] = values.values();
      return { kind: 'singleton', value: onlyValue! };
    }
    return { kind: 'enum', values };
  }

  if (types) return { kind: 'primitive', types };
  return null;
}

function extractObjectProperties(value: unknown): Map<string, PropertyDomain> | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties']) ||
    value.type !== 'object'
  ) {
    return null;
  }
  if (value.properties !== undefined && !record(value.properties)) return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || seen.has(name)) return null;
      seen.add(name);
    }
  }
  if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean') {
    return null;
  }
  const properties = new Map<string, PropertyDomain>();
  for (const name of Object.keys(value.properties ?? {}).sort(compareStrings)) {
    const domain = parsePropertyDomain(value.properties![name]);
    if (!domain) return null;
    properties.set(name, domain);
  }
  return properties;
}

function isJsonMediaType(canonical: string): boolean {
  return canonical === 'application/json' || canonical.endsWith('+json');
}

function extractRequestMedia(value: unknown): MediaMap | null {
  if (value === undefined) return new Map();
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  ) {
    return null;
  }
  const result: MediaMap = new Map();
  const seen = new Set<string>();
  for (const key of Object.keys(value.content).sort(compareStrings)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(key)) return null;
    const canonical = key.toLowerCase();
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    const media = value.content[key];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return null;
    }
    if (!isJsonMediaType(canonical)) continue;
    if (!Object.hasOwn(media, 'schema')) return null;
    const properties = extractObjectProperties(media.schema);
    if (!properties) return null;
    result.set(canonical, properties);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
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
      const op = item[method];
      if (
        !record(op) ||
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const media = extractRequestMedia(op.requestBody);
      if (!media) return null;
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_CONST_NARROWING_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_CONST_NARROWING_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** Reports retained OpenAPI 3.1 JSON request properties restricted to a scalar constant. */
export function compareOpenApiRequestConstNarrowing(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_CONST_NARROWING_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOp] of oldOperations) {
    const newOp = newOperations.get(key);
    if (!newOp) continue;
    for (const mediaType of [...oldOp.media.keys()].sort(compareStrings)) {
      const oldProps = oldOp.media.get(mediaType)!;
      const newProps = newOp.media.get(mediaType);
      if (!newProps) continue;
      for (const property of [...oldProps.keys()].sort(compareStrings)) {
        const oldDomain = oldProps.get(property)!;
        const newDomain = newProps.get(property);
        if (!newDomain || newDomain.kind !== 'singleton') continue;
        if (oldDomain.kind === 'singleton') {
          if (scalarKey(oldDomain.value) !== scalarKey(newDomain.value)) {
            diagnostics.push({
              code: 'request-property-const-changed',
              path: oldOp.path,
              method: oldOp.method,
              mediaType,
              property,
              evidenceLevel: 'static_tool',
            });
          }
          continue;
        }
        if (
          oldDomain.kind === 'primitive' &&
          oldDomain.types.size === 1 &&
          oldDomain.types.has('null') &&
          newDomain.value.kind === 'null'
        ) {
          continue;
        }
        diagnostics.push({
          code: 'request-property-const-narrowed',
          path: oldOp.path,
          method: oldOp.method,
          mediaType,
          property,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  return {
    validatorVersion: OPENAPI_REQUEST_CONST_NARROWING_VERSION,
    status: 'complete',
    diagnostics,
  };
}
