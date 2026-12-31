/** A narrow comparison of explicit discriminator mapping targets in retained OpenAPI 3.1 JSON request bodies. */
export const OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const MAX_VISITED = 20000;
const MAX_DEPTH = 12;
const MAX_COLLECTION = 1000;
const MAX_STRING = 512;
const MAX_DIAGNOSTICS = 1000;
const localSchemaRefPattern = /^#\/components\/schemas\/([A-Za-z0-9._-]+)$/;
const componentNamePattern = /^[A-Za-z0-9._-]+$/;
const pathPattern = /^\/[A-Za-z0-9_./{}~-]*$/;
const openApi31Pattern = /^3\.1\.\d+$/;
const unsupportedCompositionKeys = ['$ref', '$dynamicRef', 'allOf', 'anyOf', 'not'] as const;

type Method = (typeof methods)[number];
type Discriminator = {
  propertyName: string;
  mapping: ReadonlyMap<string, string>;
};
type Operation = {
  path: string;
  method: Method;
  operationId: string | undefined;
  tags: readonly string[];
  discriminator: Discriminator | null;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-request-discriminator-target';
      path: string;
      method: Method;
      propertyName: string;
      discriminatorValue: string;
      beforeTarget: string;
      afterTarget: string;
      operationId?: string;
      tags: readonly string[];
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-request-discriminator-mapping';
      path: string;
      method: Method;
      propertyName: string;
      discriminatorValue: string;
      beforeTarget: string;
      operationId?: string;
      tags: readonly string[];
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
    if (++count > MAX_VISITED || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > MAX_STRING) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (
      keys.length > MAX_COLLECTION ||
      (Array.isArray(v) && (v.length > MAX_COLLECTION || keys.length !== v.length))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > MAX_STRING) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function parseLocalSchemaRef(value: unknown): { ref: string; name: string } | null {
  if (typeof value !== 'string') return null;
  const match = localSchemaRefPattern.exec(value);
  if (!match || match[1] === undefined) return null;
  return { ref: value, name: match[1] };
}

function extractComponentSchemas(value: unknown): Record<string, unknown> | null {
  if (value === undefined) return {};
  if (!record(value) || !only(value, ['schemas'])) return null;
  if (value.schemas === undefined) return {};
  if (!record(value.schemas)) return null;
  for (const name of Object.keys(value.schemas)) {
    if (!componentNamePattern.test(name) || !record(value.schemas[name])) return null;
  }
  return value.schemas;
}

function extractTags(value: unknown): readonly string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const tags = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || tags.has(item)) return null;
    tags.add(item);
  }
  return [...tags].sort(compareStrings);
}

function extractRequestDiscriminator(
  value: unknown,
  componentSchemas: Record<string, unknown>,
): Discriminator | null | undefined {
  if (value === undefined) return null;
  if (!record(value) || !only(value, ['description', 'required', 'content'])) return undefined;
  if (
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean') ||
    !record(value.content)
  )
    return undefined;
  if (!Object.hasOwn(value.content, 'application/json')) return null;
  const media = value.content['application/json'];
  if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
    return undefined;
  const schema = media.schema;
  if (!record(schema)) return undefined;
  if (unsupportedCompositionKeys.some((key) => Object.hasOwn(schema, key))) return undefined;

  const hasOneOf = Object.hasOwn(schema, 'oneOf');
  const hasDiscriminator = Object.hasOwn(schema, 'discriminator');
  if (!hasOneOf && !hasDiscriminator) return null;
  if (!hasOneOf || !hasDiscriminator || !only(schema, ['oneOf', 'discriminator'])) return undefined;

  if (!Array.isArray(schema.oneOf) || schema.oneOf.length === 0) return undefined;
  const oneOfRefs = new Map<string, string>();
  const oneOfNames = new Set<string>();
  for (const alternative of schema.oneOf) {
    if (!record(alternative) || !only(alternative, ['$ref'])) return undefined;
    const parsed = parseLocalSchemaRef(alternative.$ref);
    if (!parsed || !Object.hasOwn(componentSchemas, parsed.name) || oneOfRefs.has(parsed.ref))
      return undefined;
    oneOfRefs.set(parsed.ref, parsed.name);
    oneOfNames.add(parsed.name);
  }

  const discriminator = schema.discriminator;
  if (
    !record(discriminator) ||
    !only(discriminator, ['propertyName', 'mapping']) ||
    typeof discriminator.propertyName !== 'string' ||
    discriminator.propertyName.length === 0 ||
    !record(discriminator.mapping)
  )
    return undefined;

  const mapping = new Map<string, string>();
  for (const key of Object.keys(discriminator.mapping).sort(compareStrings)) {
    if (key.length === 0) return undefined;
    const parsed = parseLocalSchemaRef(discriminator.mapping[key]);
    if (!parsed || !Object.hasOwn(componentSchemas, parsed.name) || !oneOfRefs.has(parsed.ref))
      return undefined;
    // Reject explicit mappings that collide with a different oneOf schema's implicit name.
    if (oneOfNames.has(key) && parsed.name !== key) return undefined;
    mapping.set(key, parsed.ref);
  }

  return { propertyName: discriminator.propertyName, mapping };
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths', 'components']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !openApi31Pattern.test(value.openapi) ||
    !record(value.paths)
  )
    return null;
  const componentSchemas = extractComponentSchemas(value.components);
  if (!componentSchemas) return null;

  const result = new Map<string, Operation>();
  for (const path of Object.keys(value.paths).sort(compareStrings)) {
    const item = value.paths[path];
    if (
      !pathPattern.test(path) ||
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
        !only(op, ['parameters', 'operationId', 'responses', 'requestBody', 'tags']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.responses !== undefined && !record(op.responses)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      )
        return null;
      const tags = extractTags(op.tags);
      if (!tags) return null;
      const discriminator = extractRequestDiscriminator(op.requestBody, componentSchemas);
      if (discriminator === undefined) return null;
      result.set(JSON.stringify([path, method]), {
        path,
        method,
        operationId: op.operationId,
        tags,
        discriminator,
      });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  if (a.code === 'inconclusive' || b.code === 'inconclusive') return compareStrings(a.code, b.code);
  return (
    compareStrings(a.path, b.path) ||
    compareStrings(a.method, b.method) ||
    compareStrings(a.propertyName, b.propertyName) ||
    compareStrings(a.discriminatorValue, b.discriminatorValue) ||
    compareStrings(a.code, b.code)
  );
}

/** Complete covers only retained OpenAPI 3.1 inline application/json oneOf discriminators with explicit local component mappings. */
export function compareOpenApiRequestDiscriminatorTargets(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION;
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
    if (!current || oldOperation.discriminator === null || current.discriminator === null) continue;
    if (oldOperation.discriminator.propertyName !== current.discriminator.propertyName)
      return inconclusive();

    const { propertyName } = current.discriminator;
    const identity = {
      path: current.path,
      method: current.method,
      ...(current.operationId !== undefined ? { operationId: current.operationId } : {}),
      tags: current.tags,
    };

    for (const [discriminatorValue, beforeTarget] of oldOperation.discriminator.mapping) {
      if (!current.discriminator.mapping.has(discriminatorValue)) {
        diagnostics.push({
          code: 'removed-request-discriminator-mapping',
          ...identity,
          propertyName,
          discriminatorValue,
          beforeTarget,
          evidenceLevel: 'static_tool',
        });
      } else {
        const afterTarget = current.discriminator.mapping.get(discriminatorValue)!;
        if (afterTarget !== beforeTarget) {
          diagnostics.push({
            code: 'changed-request-discriminator-target',
            ...identity,
            propertyName,
            discriminatorValue,
            beforeTarget,
            afterTarget,
            evidenceLevel: 'static_tool',
          });
        }
      }
      if (diagnostics.length > MAX_DIAGNOSTICS) return inconclusive();
    }
  }

  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
    status: 'complete',
    diagnostics,
  };
}
