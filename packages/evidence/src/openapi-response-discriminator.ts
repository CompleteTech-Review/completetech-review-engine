/** A narrow comparison of explicit discriminator mappings on OpenAPI JSON response oneOf unions. */
export const OPENAPI_RESPONSE_DISCRIMINATOR_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
const localComponentRefPattern = /^#\/components\/schemas\/([A-Za-z0-9._-]+)$/;
type Method = (typeof methods)[number];
type DiscriminatedUnion = {
  propertyName: string;
  mapping: Map<string, string>;
};
type ResponseMedia = Map<string, DiscriminatedUnion>;
type OperationResponses = {
  path: string;
  method: Method;
  responses: Map<string, ResponseMedia>;
};
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'changed-discriminator-property';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      previousPropertyName: string;
      currentPropertyName: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-discriminator-value';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      discriminatorValue: string;
      previousRef: string;
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'remapped-discriminator-value';
      path: string;
      method: Method;
      status: string;
      mediaType: string;
      discriminatorValue: string;
      previousRef: string;
      currentRef: string;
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

function isJsonMediaType(canonical: string): boolean {
  return canonical === 'application/json' || canonical.endsWith('+json');
}

function parseLocalSchemaRef(
  value: unknown,
  schemas: Record<string, unknown> | null,
): string | null {
  if (typeof value !== 'string') return null;
  const match = localComponentRefPattern.exec(value);
  if (!match || !schemas) return null;
  const name = match[1]!;
  if (!Object.hasOwn(schemas, name)) return null;
  const target = schemas[name];
  // Require a local plain object schema without chained $ref; do not inspect body semantics.
  if (!record(target) || Object.hasOwn(target, '$ref')) return null;
  return value;
}

function extractDiscriminatedUnion(
  value: unknown,
  schemas: Record<string, unknown> | null,
): DiscriminatedUnion | null {
  if (!record(value) || !only(value, ['oneOf', 'discriminator'])) return null;
  if (!Array.isArray(value.oneOf) || value.oneOf.length === 0) return null;
  const alternatives = new Set<string>();
  for (const alt of value.oneOf) {
    if (!record(alt) || !only(alt, ['$ref'])) return null;
    const resolved = parseLocalSchemaRef(alt.$ref, schemas);
    if (!resolved || alternatives.has(resolved)) return null;
    alternatives.add(resolved);
  }

  if (!record(value.discriminator) || !only(value.discriminator, ['propertyName', 'mapping'])) {
    return null;
  }
  const { propertyName, mapping: rawMapping } = value.discriminator;
  if (typeof propertyName !== 'string' || propertyName.length === 0) return null;
  // Require an explicit non-empty mapping; implicit mappings stay inconclusive.
  if (!record(rawMapping)) return null;
  const mappingKeys = Object.keys(rawMapping).sort(compareStrings);
  if (mappingKeys.length === 0) return null;

  const mapping = new Map<string, string>();
  for (const discriminatorValue of mappingKeys) {
    const resolved = parseLocalSchemaRef(rawMapping[discriminatorValue], schemas);
    if (!resolved || !alternatives.has(resolved)) return null;
    mapping.set(discriminatorValue, resolved);
  }

  return { propertyName, mapping };
}

function extractResponseContent(
  value: unknown,
  schemas: Record<string, unknown> | null,
): { ok: true; media: ResponseMedia } | { ok: false } {
  const result: ResponseMedia = new Map();
  if (value === undefined) return { ok: true, media: result };
  if (!record(value)) return { ok: false };
  const canonicalKeys: Array<{ raw: string; canonical: string }> = [];
  const seen = new Set<string>();
  for (const raw of Object.keys(value)) {
    if (!/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(raw)) return { ok: false };
    const canonical = raw.toLowerCase();
    if (seen.has(canonical)) return { ok: false };
    seen.add(canonical);
    canonicalKeys.push({ raw, canonical });
  }
  canonicalKeys.sort((a, b) => compareStrings(a.canonical, b.canonical));
  for (const { raw, canonical } of canonicalKeys) {
    const media = value[raw];
    if (
      !record(media) ||
      !only(media, ['schema', 'example', 'examples', 'encoding']) ||
      (media.schema !== undefined && !record(media.schema)) ||
      (media.examples !== undefined && !record(media.examples)) ||
      (media.encoding !== undefined && !record(media.encoding))
    ) {
      return { ok: false };
    }
    if (isJsonMediaType(canonical)) {
      const union = extractDiscriminatedUnion(media.schema, schemas);
      if (!union) return { ok: false };
      result.set(canonical, union);
    }
  }
  return { ok: true, media: result };
}

function extractResponses(
  value: unknown,
  schemas: Record<string, unknown> | null,
): Map<string, ResponseMedia> | null {
  if (!record(value)) return null;
  const result = new Map<string, ResponseMedia>();
  for (const status of Object.keys(value).sort(compareStrings)) {
    // Reject default, range declarations (e.g. 2XX), $ref, extensions and malformed keys.
    if (!/^[1-5][0-9]{2}$/.test(status)) return null;
    const response = value[status];
    if (
      !record(response) ||
      !only(response, ['description', 'content', 'headers', 'links']) ||
      (response.description !== undefined && typeof response.description !== 'string') ||
      (response.headers !== undefined && !record(response.headers)) ||
      (response.links !== undefined && !record(response.links))
    ) {
      return null;
    }
    const content = extractResponseContent(response.content, schemas);
    if (!content.ok) return null;
    result.set(status, content.media);
  }
  return result;
}

function extractSchemas(
  value: unknown,
): { ok: true; schemas: Record<string, unknown> | null } | { ok: false } {
  if (value === undefined) return { ok: true, schemas: null };
  if (!record(value) || !only(value, ['schemas'])) return { ok: false };
  if (value.schemas === undefined) return { ok: true, schemas: null };
  if (!record(value.schemas)) return { ok: false };
  for (const name of Object.keys(value.schemas)) {
    if (!/^[A-Za-z0-9._-]+$/.test(name) || !record(value.schemas[name])) return { ok: false };
  }
  return { ok: true, schemas: value.schemas };
}

function extract(value: unknown): Map<string, OperationResponses> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'components', 'paths']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  ) {
    return null;
  }
  const components = extractSchemas(value.components);
  if (!components.ok) return null;
  const result = new Map<string, OperationResponses>();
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
        !only(op, ['parameters', 'operationId', 'responses']) ||
        (op.parameters !== undefined && !Array.isArray(op.parameters)) ||
        (op.operationId !== undefined &&
          (typeof op.operationId !== 'string' || op.operationId.length > 128))
      ) {
        return null;
      }
      const responses = extractResponses(op.responses, components.schemas);
      if (!responses) return null;
      result.set(JSON.stringify([path, method]), { path, method, responses });
    }
  }
  return result;
}

function inconclusive(): {
  validatorVersion: typeof OPENAPI_RESPONSE_DISCRIMINATOR_VERSION;
  status: 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  return {
    validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive' }],
  };
}

/** A complete result covers only explicit discriminator mappings on retained JSON oneOf responses. */
export function compareOpenApiResponseDiscriminators(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_RESPONSE_DISCRIMINATOR_VERSION;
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
    const currentOperation = newOperations.get(opKey);
    if (!currentOperation) continue;
    for (const [status, oldMediaMap] of oldOperation.responses) {
      const currentMediaMap = currentOperation.responses.get(status);
      if (!currentMediaMap) continue;
      for (const [mediaType, oldUnion] of oldMediaMap) {
        const currentUnion = currentMediaMap.get(mediaType);
        if (!currentUnion) continue;
        if (oldUnion.propertyName !== currentUnion.propertyName) {
          diagnostics.push({
            code: 'changed-discriminator-property',
            path: oldOperation.path,
            method: oldOperation.method,
            status,
            mediaType,
            previousPropertyName: oldUnion.propertyName,
            currentPropertyName: currentUnion.propertyName,
            evidenceLevel: 'static_tool',
          });
          continue;
        }
        for (const [discriminatorValue, previousRef] of oldUnion.mapping) {
          if (!currentUnion.mapping.has(discriminatorValue)) {
            diagnostics.push({
              code: 'removed-discriminator-value',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              mediaType,
              discriminatorValue,
              previousRef,
              evidenceLevel: 'static_tool',
            });
            continue;
          }
          const currentRef = currentUnion.mapping.get(discriminatorValue)!;
          if (currentRef !== previousRef) {
            diagnostics.push({
              code: 'remapped-discriminator-value',
              path: oldOperation.path,
              method: oldOperation.method,
              status,
              mediaType,
              discriminatorValue,
              previousRef,
              currentRef,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }
  return {
    validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
    status: 'complete',
    diagnostics,
  };
}
