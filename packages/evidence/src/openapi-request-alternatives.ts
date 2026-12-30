/** A narrow comparison of inline OpenAPI JSON request schema alternatives. */
export const OPENAPI_REQUEST_ALTERNATIVES_VERSION = '1.0.0';
const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type Operation = { path: string; method: Method; alternatives: Set<string> | null };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'removed-request-alternative';
      path: string;
      method: Method;
      schema: string;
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

function parseAlternatives(
  schema: unknown,
  components: Record<string, unknown>,
): Set<string> | null {
  if (!record(schema) || !Object.hasOwn(schema, 'oneOf')) return null;
  if (!only(schema, ['oneOf']) || !Array.isArray(schema.oneOf) || schema.oneOf.length < 1)
    return null;
  const result = new Set<string>();
  for (const branch of schema.oneOf) {
    if (!record(branch) || !only(branch, ['$ref']) || typeof branch.$ref !== 'string') return null;
    const match = /^#\/components\/schemas\/([A-Za-z0-9._-]+)$/.exec(branch.$ref);
    const name = match?.[1];
    if (!name || !Object.hasOwn(components, name) || !record(components[name])) return null;
    if (result.has(name)) return null;
    result.add(name);
  }
  return result;
}

function extract(value: unknown): Map<string, Operation> | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths', 'components']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.0\.\d+$/.test(value.openapi) ||
    !record(value.paths) ||
    (value.components !== undefined &&
      (!record(value.components) ||
        !only(value.components, ['schemas']) ||
        (value.components.schemas !== undefined && !record(value.components.schemas))))
  )
    return null;
  const components =
    value.components?.schemas && record(value.components.schemas) ? value.components.schemas : {};
  const result = new Map<string, Operation>();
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
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      let alternatives: Set<string> | null = null;
      if (operation.requestBody !== undefined) {
        const body = operation.requestBody;
        if (
          !record(body) ||
          !only(body, ['description', 'required', 'content']) ||
          (body.description !== undefined && typeof body.description !== 'string') ||
          (body.required !== undefined && typeof body.required !== 'boolean') ||
          !record(body.content)
        )
          return null;
        const mediaTypes = new Set<string>();
        for (const mediaType of Object.keys(body.content)) {
          const canonical = mediaType.toLowerCase();
          if (
            !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(mediaType) ||
            mediaTypes.has(canonical)
          )
            return null;
          mediaTypes.add(canonical);
          const media = body.content[mediaType];
          if (
            !record(media) ||
            !only(media, ['schema', 'example', 'examples', 'encoding']) ||
            (media.schema !== undefined && !record(media.schema)) ||
            (media.examples !== undefined && !record(media.examples)) ||
            (media.encoding !== undefined && !record(media.encoding))
          )
            return null;
          if (canonical === 'application/json' && media.schema !== undefined) {
            if (Object.hasOwn(media.schema, 'oneOf')) {
              alternatives = parseAlternatives(media.schema, components);
              if (!alternatives) return null;
            }
          }
        }
      }
      result.set(JSON.stringify([path, method]), { path, method, alternatives });
    }
  }
  return result;
}

/** Reports removed local component choices for retained operations with supported JSON bodies. */
export function compareOpenApiRequestAlternatives(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_ALTERNATIVES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations)
    return {
      validatorVersion: OPENAPI_REQUEST_ALTERNATIVES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Diagnostic[] = [];
  for (const [key, oldOperation] of oldOperations) {
    const current = newOperations.get(key);
    if (!current || !oldOperation.alternatives || !current.alternatives) continue;
    for (const name of [...oldOperation.alternatives].sort()) {
      if (!current.alternatives.has(name))
        diagnostics.push({
          code: 'removed-request-alternative',
          path: oldOperation.path,
          method: oldOperation.method,
          schema: name,
          evidenceLevel: 'static_tool',
        });
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_ALTERNATIVES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
