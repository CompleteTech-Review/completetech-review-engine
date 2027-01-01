/** A narrow comparison of inline OpenAPI 3.1 JSON request map propertyNames enums. */
export const OPENAPI_REQUEST_PROPERTY_NAMES_VERSION = '1.0.0';

const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof methods)[number];
type AllowedNames = readonly string[] | null;
type Operation = { path: string; method: Method; media: Map<string, AllowedNames> };
type Diagnostic =
  | { code: 'inconclusive' }
  | {
      code: 'restricted-property-names';
      path: string;
      method: Method;
      mediaType: 'application/json';
      allowedNames: readonly string[];
      evidenceLevel: 'static_tool';
    }
  | {
      code: 'removed-property-names';
      path: string;
      method: Method;
      mediaType: 'application/json';
      removedNames: readonly string[];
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

function extractSchemaPropertyNames(
  value: unknown,
): { ok: true; allowedNames: AllowedNames } | { ok: false } {
  if (
    !record(value) ||
    !only(value, ['type', 'additionalProperties', 'propertyNames']) ||
    value.type !== 'object'
  )
    return { ok: false };
  if (Object.hasOwn(value, 'additionalProperties') && value.additionalProperties !== true)
    return { ok: false };
  if (!Object.hasOwn(value, 'propertyNames')) return { ok: true, allowedNames: null };

  const pn = value.propertyNames;
  if (!record(pn) || !only(pn, ['type', 'enum'])) return { ok: false };
  if (Object.hasOwn(pn, 'type') && pn.type !== 'string') return { ok: false };
  if (!Object.hasOwn(pn, 'enum') || !Array.isArray(pn.enum) || pn.enum.length === 0)
    return { ok: false };

  const seen = new Set<string>();
  for (const item of pn.enum) {
    if (typeof item !== 'string' || seen.has(item)) return { ok: false };
    seen.add(item);
  }
  return { ok: true, allowedNames: [...seen].sort(compareStrings) };
}

function requestMedia(value: unknown): Map<string, AllowedNames> | null {
  if (
    !record(value) ||
    !only(value, ['description', 'required', 'content']) ||
    (value.description !== undefined && typeof value.description !== 'string') ||
    (value.required !== undefined && typeof value.required !== 'boolean')
  )
    return null;
  if (value.content === undefined || !record(value.content)) return null;
  const result = new Map<string, AllowedNames>();
  for (const mediaType of Object.keys(value.content).sort(compareStrings)) {
    if (mediaType !== 'application/json') continue;
    const media = value.content[mediaType];
    if (!record(media) || !only(media, ['schema']) || !Object.hasOwn(media, 'schema')) return null;
    const parsed = extractSchemaPropertyNames(media.schema);
    if (!parsed.ok) return null;
    result.set(mediaType, parsed.allowedNames);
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
  )
    return null;
  const result = new Map<string, Operation>();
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
        !only(operation, ['parameters', 'operationId', 'responses', 'requestBody']) ||
        (operation.parameters !== undefined && !Array.isArray(operation.parameters)) ||
        (operation.responses !== undefined && !record(operation.responses)) ||
        (operation.operationId !== undefined &&
          (typeof operation.operationId !== 'string' || operation.operationId.length > 128))
      )
        return null;
      let media = new Map<string, AllowedNames>();
      if (operation.requestBody !== undefined) {
        const extracted = requestMedia(operation.requestBody);
        if (!extracted) return null;
        media = extracted;
      }
      result.set(JSON.stringify([path, method]), { path, method, media });
    }
  }
  return result;
}

function inconclusive() {
  return {
    validatorVersion:
      OPENAPI_REQUEST_PROPERTY_NAMES_VERSION as typeof OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
    status: 'inconclusive' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  };
}

/** Compares inline OpenAPI 3.1 JSON request map propertyNames constraints on retained operations. */
export function compareOpenApiRequestPropertyNames(
  before: unknown,
  after: unknown,
): {
  validatorVersion: typeof OPENAPI_REQUEST_PROPERTY_NAMES_VERSION;
  status: 'complete' | 'inconclusive';
  diagnostics: readonly Diagnostic[];
} {
  bound(before);
  bound(after);
  const oldOperations = extract(before);
  const newOperations = extract(after);
  if (!oldOperations || !newOperations) return inconclusive();

  const diagnostics: Diagnostic[] = [];
  const operations = [...oldOperations].sort(
    ([, a], [, b]) => compareStrings(a.path, b.path) || compareStrings(a.method, b.method),
  );
  for (const [key, oldOperation] of operations) {
    const current = newOperations.get(key);
    if (!current) continue;
    const oldAllowed = oldOperation.media.get('application/json');
    const newAllowed = current.media.get('application/json');
    if (oldAllowed === undefined || newAllowed === undefined) continue;
    if (newAllowed === null) continue;
    if (oldAllowed === null) {
      diagnostics.push({
        code: 'restricted-property-names',
        path: current.path,
        method: current.method,
        mediaType: 'application/json',
        allowedNames: newAllowed,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const newSet = new Set(newAllowed);
    const removedNames = oldAllowed.filter((name) => !newSet.has(name));
    if (removedNames.length > 0) {
      diagnostics.push({
        code: 'removed-property-names',
        path: current.path,
        method: current.method,
        mediaType: 'application/json',
        removedNames,
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: OPENAPI_REQUEST_PROPERTY_NAMES_VERSION,
    status: 'complete',
    diagnostics,
  };
}
