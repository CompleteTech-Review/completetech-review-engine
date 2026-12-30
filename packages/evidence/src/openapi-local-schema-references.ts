import { compareOpenApiRequestProperties } from './openapi-request-properties.js';

/** Bounded adapter that resolves local component schema references before comparing request bodies. */
export const OPENAPI_LOCAL_SCHEMA_REFERENCES_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];

const SCHEMA_POINTER_PREFIX = '#/components/schemas/';
const MAX_REF_DEPTH = 12;
const MAX_VALUES = 20000;
const MAX_DEPTH = 12;
const MAX_ENTRIES = 1000;
const MAX_STRING_LENGTH = 512;

type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'new-required-request-property';
      path: string;
      method: Method;
      property: string;
      evidenceLevel: 'static_tool';
      beforeRef?: string;
      afterRef?: string;
    };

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
    if (++count > MAX_VALUES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof v === 'string') {
      if (v.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if ((!record(v) && !Array.isArray(v)) || active.has(v))
      throw new Error('invalid or oversized input');
    active.add(v);
    const keys = Object.keys(v);
    if (
      keys.length > MAX_ENTRIES ||
      (Array.isArray(v) && (v.length > MAX_ENTRIES || keys.length !== v.length))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (key.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      visit((v as Record<string, unknown>)[key], depth + 1);
    }
    active.delete(v);
  }
  visit(value, 0);
}

function only(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function countExpandedValues(value: unknown, budget: { remaining: number }): boolean {
  if (--budget.remaining < 0) return false;
  if (value === null || typeof value !== 'object') return true;
  const keys = Object.keys(value);
  for (const key of keys) {
    if (!countExpandedValues((value as Record<string, unknown>)[key], budget)) return false;
  }
  return true;
}

function parseLocalSchemaPointer(ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref.startsWith(SCHEMA_POINTER_PREFIX)) return null;
  const rawToken = ref.slice(SCHEMA_POINTER_PREFIX.length);
  if (rawToken.length === 0 || rawToken.includes('/')) return null;

  let decodedToken: string;
  try {
    decodedToken = decodeURIComponent(rawToken);
  } catch {
    return null;
  }

  if (decodedToken.length === 0 || /~(?![01])/.test(decodedToken)) return null;
  return decodedToken.replace(/~([01])/g, (_, digit: string) => (digit === '1' ? '/' : '~'));
}

function resolveSchema(
  schema: unknown,
  schemas: Record<string, unknown> | undefined,
): { schema: unknown; originalRef?: string } | null {
  if (!record(schema) || !Object.hasOwn(schema, '$ref')) {
    return { schema };
  }

  if (Object.keys(schema).length !== 1) return null;
  const originalRef = schema.$ref;
  if (typeof originalRef !== 'string') return null;
  if (!schemas) return null;

  const seen = new Set<string>();
  let currentRef: unknown = originalRef;
  for (let depth = 0; depth < MAX_REF_DEPTH; depth++) {
    const name = parseLocalSchemaPointer(currentRef);
    if (name === null || seen.has(name) || !Object.hasOwn(schemas, name)) return null;
    seen.add(name);
    const target = schemas[name];
    if (!record(target) || !Object.hasOwn(target, '$ref')) {
      return { schema: target, originalRef };
    }
    if (Object.keys(target).length !== 1) return null;
    currentRef = target.$ref;
  }

  return null;
}

function resolveDocument(
  value: unknown,
): { document: Record<string, unknown>; refs: Map<string, string> } | null {
  if (
    !record(value) ||
    !only(value, ['openapi', 'info', 'paths', 'components']) ||
    (value.info !== undefined && !record(value.info)) ||
    typeof value.openapi !== 'string' ||
    !/^3\.(0|1)\.\d+$/.test(value.openapi) ||
    !record(value.paths)
  )
    return null;

  let componentSchemas: Record<string, unknown> | undefined;
  if (value.components !== undefined) {
    if (!record(value.components) || !only(value.components, ['schemas'])) return null;
    if (value.components.schemas !== undefined) {
      if (!record(value.components.schemas)) return null;
      componentSchemas = value.components.schemas;
    }
  }

  const refs = new Map<string, string>();
  const resolvedPaths: Record<string, unknown> = {};
  const budget = { remaining: MAX_VALUES };

  for (const path of Object.keys(value.paths).sort()) {
    const item = value.paths[path];
    if (
      !/^\/[A-Za-z0-9_./{}~-]*$/.test(path) ||
      !record(item) ||
      !only(item, ['parameters', ...methods]) ||
      (item.parameters !== undefined && !Array.isArray(item.parameters))
    )
      return null;

    const resolvedItem: Record<string, unknown> = {};
    if (item.parameters !== undefined) resolvedItem.parameters = item.parameters;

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
      )
        return null;

      const resolvedOp: Record<string, unknown> = {};
      if (op.parameters !== undefined) resolvedOp.parameters = op.parameters;
      if (op.operationId !== undefined) resolvedOp.operationId = op.operationId;
      if (op.responses !== undefined) resolvedOp.responses = op.responses;

      if (op.requestBody !== undefined) {
        const body = op.requestBody;
        if (!record(body) || !only(body, ['description', 'required', 'content'])) return null;
        if (
          (body.description !== undefined && typeof body.description !== 'string') ||
          (body.required !== undefined && typeof body.required !== 'boolean') ||
          !record(body.content)
        )
          return null;

        if (Object.hasOwn(body.content, 'application/json')) {
          const media = body.content['application/json'];
          if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema'))
            return null;

          const resolved = resolveSchema(media.schema, componentSchemas);
          if (!resolved) return null;
          if (!countExpandedValues(resolved.schema, budget)) return null;

          if (resolved.originalRef !== undefined) {
            refs.set(JSON.stringify([path, method]), resolved.originalRef);
          }

          const resolvedContent: Record<string, unknown> = {
            ...body.content,
            'application/json': { schema: resolved.schema },
          };
          const resolvedBody: Record<string, unknown> = {
            ...body,
            content: resolvedContent,
          };
          resolvedOp.requestBody = resolvedBody;
        } else {
          resolvedOp.requestBody = body;
        }
      }

      resolvedItem[method] = resolvedOp;
    }

    resolvedPaths[path] = resolvedItem;
  }

  const document: Record<string, unknown> = {
    openapi: value.openapi,
    paths: resolvedPaths,
  };
  if (value.info !== undefined) document.info = value.info;

  return { document, refs };
}

/**
 * Resolves same-document JSON pointers into `components.schemas` for each revision
 * independently, then delegates to `compareOpenApiRequestProperties`.
 */
export function compareOpenApiLocalSchemaRequestProperties(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_LOCAL_SCHEMA_REFERENCES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);

  const oldResolved = resolveDocument(before);
  const newResolved = resolveDocument(after);
  if (!oldResolved || !newResolved) {
    return {
      validatorVersion: OPENAPI_LOCAL_SCHEMA_REFERENCES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const delegated = compareOpenApiRequestProperties(oldResolved.document, newResolved.document);
  if (delegated.status === 'inconclusive') {
    return {
      validatorVersion: OPENAPI_LOCAL_SCHEMA_REFERENCES_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Diagnostic[] = delegated.diagnostics.map((diagnostic) => {
    if (diagnostic.code === 'inconclusive') return diagnostic;
    const key = JSON.stringify([diagnostic.path, diagnostic.method]);
    const beforeRef = oldResolved.refs.get(key);
    const afterRef = newResolved.refs.get(key);
    return {
      ...diagnostic,
      ...(beforeRef !== undefined ? { beforeRef } : {}),
      ...(afterRef !== undefined ? { afterRef } : {}),
    };
  });

  return {
    validatorVersion: OPENAPI_LOCAL_SCHEMA_REFERENCES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
